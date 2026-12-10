/**
 * Receipt printers chosen by model, and the cloud print queue polled by Epson (Server Direct Print) and Star
 * (CloudPRNT) printers.
 */
import { deflateSync } from "node:zlib";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { TenantFixture } from "../../src/infrastructure/database/fixtures.js";
import { type StaffClient, loginStaff } from "../helpers/clients.js";
import { type Harness, TEST_PASSWORD, createHarness } from "../helpers/harness.js";

let h: Harness;
let A: TenantFixture;
let owner: StaffClient;
let cashier: StaffClient;

interface Printer {
  id: string;
  name: string;
  model: string;
  paperMm: number;
  isDefault: boolean;
  online: boolean;
  version: number;
  deviceToken: string | null;
}

/** A small receipt raster: `rows` rows of `width` dots with a black bar on top. */
function raster(width: number, rows: number) {
  const bytes = Buffer.alloc((width / 8) * rows);
  bytes.fill(0xff, 0, width / 8);
  return {
    widthDots: width,
    heightDots: rows,
    rasterDeflateBase64: deflateSync(bytes).toString("base64"),
  };
}

async function printers(c: StaffClient): Promise<Printer[]> {
  const res = await c.get("/printers");
  expect(res.status).toBe(200);
  return res.body.printers as Printer[];
}

const epson = (token: string, form: Record<string, string>) =>
  request(h.app).post(`/api/v1/cloudprint/epson/${token}`).type("form").send(form);

beforeAll(async () => {
  h = await createHarness();
  A = await h.fixture({ planCode: "standard" });
  [owner, cashier] = await Promise.all([
    loginStaff(h.app, A.users.owner.email, TEST_PASSWORD),
    loginStaff(h.app, A.users.cashier.email, TEST_PASSWORD),
  ]);
});
afterAll(async () => h.close());

describe("printer settings", () => {
  it("owners add printers by model; the model decides paper widths and the token", async () => {
    expect(
      (await cashier.post("/printers", { name: "Register", model: "epson_tm_m30iii", paperMm: 80 }))
        .status,
    ).toBe(403);
    const unknown = await owner.post("/printers", { name: "X", model: "acme_9000", paperMm: 80 });
    expect(unknown.status).toBe(422);
    expect(unknown.body.error.code).toBe("unknown_printer_model");
    const paper = await owner.post("/printers", {
      name: "X",
      model: "star_mc_print2",
      paperMm: 80,
    });
    expect(paper.status).toBe(422);
    expect(paper.body.error.code).toBe("unsupported_paper_width");

    const created = await owner.post("/printers", {
      name: "Register",
      model: "epson_tm_m30iii",
      paperMm: 80,
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const list = await printers(owner);
    expect(list).toHaveLength(1);
    // The first printer becomes the default; cloud models get a token (shown to owners only).
    expect(list[0]).toMatchObject({ name: "Register", isDefault: true, online: false });
    expect(list[0]!.deviceToken).toMatch(/^[A-Za-z0-9_-]{22,}$/);
    expect((await printers(cashier))[0]!.deviceToken).toBeNull();

    const browser = await owner.post("/printers", {
      name: "Office",
      model: "other_browser",
      paperMm: 76,
    });
    expect(browser.status).toBe(201);
    const office = (await printers(owner)).find((p) => p.name === "Office")!;
    expect(office).toMatchObject({ isDefault: false, deviceToken: null });
    const job = await cashier.post(`/printers/${office.id}/jobs`, {
      kind: "test",
      ...raster(576, 8),
    });
    expect(job.status).toBe(422);
    expect(job.body.error.code).toBe("printer_not_cloud");
  });

  it("Bluetooth models print through the maker's app on the tablet: no URL, no cloud jobs", async () => {
    for (const [name, model, paperMm] of [
      ["Seiko tablet", "sii_rp_f10", 80],
      ["Star tablet", "star_sm_l200_app", 58],
      ["Epson tablet", "epson_tm_m30iii_app", 80],
      ["Android tablet", "other_rawbt", 58],
    ] as const) {
      const res = await owner.post("/printers", { name, model, paperMm });
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      const p = (await printers(owner)).find((x) => x.name === name)!;
      expect(p).toMatchObject({ model, paperMm, deviceToken: null, online: false });
      const job = await cashier.post(`/printers/${p.id}/jobs`, {
        kind: "test",
        ...raster(paperMm === 58 ? 384 : 576, 8),
      });
      expect(job.status).toBe(422);
      expect(job.body.error.code).toBe("printer_not_cloud");
      expect((await owner.del(`/printers/${p.id}`)).status).toBe(204);
    }
    // Paper widths follow the model: the SM-L200 takes 58 mm only.
    const wide = await owner.post("/printers", {
      name: "Too wide",
      model: "star_sm_l200_app",
      paperMm: 80,
    });
    expect(wide.status).toBe(422);
    expect(wide.body.error.code).toBe("unsupported_paper_width");
  });
});

describe("Epson Server Direct Print", () => {
  it("collects a queued receipt as ePOS-Print XML and reports the result", async () => {
    const p = (await printers(owner)).find((x) => x.model === "epson_tm_m30iii")!;
    const token = p.deviceToken!;

    // Too wide for 80 mm paper (576 dots).
    expect(
      (await cashier.post(`/printers/${p.id}/jobs`, { kind: "test", ...raster(640, 8) })).status,
    ).toBe(400);
    // Size mismatch.
    const bad = raster(576, 8);
    expect(
      (await cashier.post(`/printers/${p.id}/jobs`, { ...bad, kind: "test", heightDots: 9 }))
        .status,
    ).toBe(400);

    const queued = await cashier.post(`/printers/${p.id}/jobs`, {
      kind: "test",
      ...raster(576, 300),
    });
    expect(queued.status, JSON.stringify(queued.body)).toBe(201);
    expect(queued.body.status).toBe("queued");

    expect((await epson("x".repeat(30), { ConnectionType: "GetRequest" })).status).toBe(404);

    const poll = await epson(token, { ConnectionType: "GetRequest", ID: "printer1" });
    expect(poll.status).toBe(200);
    expect(poll.headers["content-type"]).toContain("text/xml");
    expect(poll.text).toContain(`<printjobid>${queued.body.id as string}</printjobid>`);
    // 300 rows in 256-row chunks.
    expect(poll.text.match(/<image width="576"/g)).toHaveLength(2);
    expect(poll.text).toContain('<cut type="feed"/>');
    expect((await cashier.get(`/print-jobs/${queued.body.id as string}`)).body.status).toBe("sent");
    expect((await printers(owner)).find((x) => x.id === p.id)!.online).toBe(true);

    // Nothing else waiting: empty answer.
    const idle = await epson(token, { ConnectionType: "GetRequest" });
    expect(idle.status).toBe(200);
    expect(idle.text).toBe("");

    const done = await epson(token, {
      ConnectionType: "SetResponse",
      ResponseFile: `<?xml version="1.0" encoding="utf-8"?><PrintResponseInfo Version="2.00"><ePOSPrint><Parameter><devid>local_printer</devid><printjobid>${queued.body.id as string}</printjobid></Parameter><PrintResponse><response success="true" code="" status="251658262" battery="0"/></PrintResponse></ePOSPrint></PrintResponseInfo>`,
    });
    expect(done.status).toBe(200);
    expect((await cashier.get(`/print-jobs/${queued.body.id as string}`)).body).toMatchObject({
      status: "printed",
      error: null,
    });
  });

  it("a job the printer never collects fails instead of printing hours later", async () => {
    const p = (await printers(owner)).find((x) => x.model === "epson_tm_m30iii")!;
    const queued = await cashier.post(`/printers/${p.id}/jobs`, {
      kind: "test",
      ...raster(576, 4),
    });
    await h.asTenant(A.tenantId, (tx) =>
      tx
        .updateTable("print_jobs")
        .set({ created_at: new Date(Date.now() - 11 * 60_000) })
        .where("id", "=", queued.body.id as string)
        .execute(),
    );
    const poll = await epson(p.deviceToken!, { ConnectionType: "GetRequest" });
    expect(poll.text).toBe("");
    expect((await cashier.get(`/print-jobs/${queued.body.id as string}`)).body).toMatchObject({
      status: "failed",
      error: "not_collected",
    });
  });
});

describe("Star CloudPRNT", () => {
  it("announces the job, serves it as PNG and takes the confirmation", async () => {
    const created = await owner.post("/printers", {
      name: "Kitchen pass",
      model: "star_mc_print3",
      paperMm: 58,
    });
    expect(created.status).toBe(201);
    const p = (await printers(owner)).find((x) => x.id === created.body.id)!;
    const base = `/api/v1/cloudprint/star/${p.deviceToken!}`;

    const empty = await request(h.app)
      .post(base)
      .send({ statusCode: "200%20OK", printerMAC: "00:11:62:00:00:01" });
    expect(empty.body).toEqual({ jobReady: false });

    const queued = await cashier.post(`/printers/${p.id}/jobs`, {
      kind: "test",
      ...raster(384, 40),
    });
    expect(queued.status, JSON.stringify(queued.body)).toBe(201);
    const ready = await request(h.app).post(base).send({ statusCode: "200%20OK" });
    expect(ready.body).toEqual({
      jobReady: true,
      mediaTypes: ["image/png"],
      jobToken: queued.body.id,
    });

    const png = await request(h.app)
      .get(`${base}?type=image/png&mac=00:11:62:00:00:01&token=${queued.body.id as string}`)
      .buffer(true)
      .parse((res, cb) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () => cb(null, Buffer.concat(chunks)));
      });
    expect(png.status).toBe(200);
    expect(png.headers["content-type"]).toBe("image/png");
    expect((png.body as Buffer).subarray(1, 4).toString()).toBe("PNG");

    const confirm = await request(h.app).delete(
      `${base}?code=200%20OK&mac=00:11:62:00:00:01&token=${queued.body.id as string}`,
    );
    expect(confirm.status).toBe(200);
    expect((await cashier.get(`/print-jobs/${queued.body.id as string}`)).body.status).toBe(
      "printed",
    );
  });

  it("switching a printer to a non-cloud model revokes its URL", async () => {
    const p = (await printers(owner)).find((x) => x.model === "star_mc_print3")!;
    const put = await owner.put(`/printers/${p.id}`, {
      name: p.name,
      model: "other_browser",
      paperMm: 58,
      version: p.version,
    });
    expect(put.status, JSON.stringify(put.body)).toBe(204);
    expect(
      (await request(h.app).post(`/api/v1/cloudprint/star/${p.deviceToken!}`).send({})).status,
    ).toBe(404);
    expect((await owner.del(`/printers/${p.id}`)).status).toBe(204);
    expect((await printers(owner)).some((x) => x.id === p.id)).toBe(false);
  });
});
