/**
 * POS hardware end to end through the HTTP API (real PostgreSQL with RLS, Redis): registered terminals, the cash
 * drawer after cash payments (once per payment, whatever the retries), drawer commands on the cloud printer queue
 * (never re-sent, never late), device-executed drawer operations (claim once, report), manual / refund / recovery
 * openings with permissions and audit, receipt prints and reprints, and the receipt history.
 *
 * The printers here are the protocol endpoints driven by the test the way Epson / Star firmware calls them. That
 * proves our side of each protocol, NOT that any physical printer or drawer works (see docs/hardware).
 */
import { randomUUID } from "node:crypto";
import { deflateSync } from "node:zlib";
import { type Transaction, sql } from "kysely";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { TenantFixture } from "../../src/infrastructure/database/fixtures.js";
import type { Database } from "../../src/infrastructure/database/schema.js";
import { type StaffClient, idem, loginStaff } from "../helpers/clients.js";
import { type Harness, TEST_PASSWORD, createHarness } from "../helpers/harness.js";
import { storefront } from "../helpers/online.js";

let h: Harness;

interface Branch {
  f: TenantFixture;
  owner: StaffClient;
  manager: StaffClient;
  cashier: StaffClient;
}

async function branch(opts: { online?: boolean } = {}): Promise<Branch> {
  const f = await h.fixture({ planCode: "standard", online: opts.online ?? false });
  const [owner, manager, cashier] = await Promise.all([
    loginStaff(h.app, f.users.owner.email, TEST_PASSWORD),
    loginStaff(h.app, f.users.manager.email, TEST_PASSWORD),
    loginStaff(h.app, f.users.cashier.email, TEST_PASSWORD),
  ]);
  return { f, owner, manager, cashier };
}

async function addPrinter(b: Branch, model: string, paperMm = 80) {
  const res = await b.owner.post("/printers", { name: model.slice(0, 40), model, paperMm });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  const list = (await b.owner.get("/printers")).body.printers as {
    id: string;
    deviceToken: string | null;
  }[];
  const p = list.find((x) => x.id === res.body.id)!;
  return { id: p.id, token: p.deviceToken };
}

interface Terminal {
  id: string;
  key: string;
  version: number;
}

async function addTerminal(
  b: Branch,
  settings: Partial<{
    receiptPrinterId: string | null;
    autoPrint: boolean;
    autoDrawer: boolean;
    drawerConnection: "none" | "printer";
    drawerPin: "pin2" | "pin5";
    refundDrawer: boolean;
  }> = {},
): Promise<Terminal> {
  const created = await b.owner.post("/terminals", { name: "Register 1" });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  const id = created.body.id as string;
  const key = `${id}.${created.body.secret as string}`;
  const put = await b.owner.put(`/terminals/${id}`, {
    name: "Register 1",
    receiptPrinterId: null,
    autoPrint: true,
    autoDrawer: true,
    drawerConnection: settings.receiptPrinterId ? "printer" : "none",
    drawerPin: "pin2",
    refundDrawer: false,
    version: 1,
    ...settings,
  });
  expect(put.status, JSON.stringify(put.body)).toBe(204);
  return { id, key, version: 2 };
}

const T = (t: Terminal) => ({ "X-Terminal-Key": t.key });

async function openTable(b: Branch, table = 0) {
  const session = await b.owner.post(`/tables/${b.f.tables[table]!.id}/sessions`, {
    guestCount: 2,
  });
  expect(session.status, JSON.stringify(session.body)).toBe(201);
  const sessionId = session.body.session.id as string;
  const order = await b.owner.post(
    `/sessions/${sessionId}/orders`,
    { items: [{ menuItemId: b.f.menu[0]!.id, quantity: 1 }] },
    idem(),
  );
  expect(order.status, JSON.stringify(order.body)).toBe(201);
  const bill = (await b.owner.get(`/sessions/${sessionId}/bill`)).body;
  return { sessionId, totalYen: bill.totalYen as number };
}

function pay(
  c: StaffClient,
  s: { sessionId: string; totalYen: number },
  headers: Record<string, string> = {},
  amountReceivedYen = s.totalYen + 1000,
) {
  return c.post(
    `/sessions/${s.sessionId}/checkout/cash`,
    { amountReceivedYen, expectedTotalYen: s.totalYen },
    { ...idem(), ...headers },
  );
}

const epson = (token: string, form: Record<string, string>) =>
  request(h.app).post(`/api/v1/cloudprint/epson/${token}`).type("form").send(form);

const epsonOk = (jobId: string) =>
  `<ePOSPrint><Parameter><printjobid>${jobId}</printjobid></Parameter><PrintResponse><response success="true" code="" status="251658262"/></PrintResponse></ePOSPrint>`;

/** The migrator connection inside a tenant (RLS is forced even for it): fixtures only (moving times). */
function asMigrator<T>(
  tenantId: string,
  fn: (tx: Transaction<Database>) => Promise<T>,
): Promise<T> {
  return h.migratorDb.transaction().execute(async (tx) => {
    await sql`SELECT set_config('app.tenant_id', ${tenantId}, true)`.execute(tx);
    return fn(tx);
  });
}

async function audits(tenantId: string, action: string) {
  return asMigrator(tenantId, (db) =>
    db
      .selectFrom("audit_events")
      .select(["target_id", "metadata", "actor_id"])
      .where("tenant_id", "=", tenantId)
      .where("action", "=", action)
      .execute(),
  );
}

async function drawerOps(tenantId: string) {
  return asMigrator(tenantId, (db) =>
    db.selectFrom("drawer_operations").selectAll().orderBy("created_at").execute(),
  );
}

/** Moves this tenant's receipt prints into the past (beyond the double-tap guard). */
async function agePrints(tenantId: string, seconds = 10) {
  await asMigrator(tenantId, (db) =>
    db
      .updateTable("receipt_prints")
      .set({ created_at: sql`created_at - make_interval(secs => ${seconds})` })
      .where("tenant_id", "=", tenantId)
      .execute(),
  );
}

async function paymentCount(tenantId: string) {
  return (await asMigrator(tenantId, (db) => db.selectFrom("payments").select("id").execute()))
    .length;
}

function raster(width = 576, rows = 4) {
  const bytes = Buffer.alloc((width / 8) * rows);
  bytes.fill(0xff, 0, width / 8);
  return {
    widthDots: width,
    heightDots: rows,
    rasterDeflateBase64: deflateSync(bytes).toString("base64"),
  };
}

beforeAll(async () => {
  h = await createHarness({
    limits: { drawerOpenPerTerminal: { points: 4, durationSeconds: 60 } },
  });
});
afterAll(async () => h.close());

describe("terminals", () => {
  it("owners register a device; the secret identifies it; nobody else can impersonate it", async () => {
    const b = await branch();
    expect((await b.manager.post("/terminals", { name: "X" })).status).toBe(403);
    expect((await b.cashier.post("/terminals", { name: "X" })).status).toBe(403);
    const t = await addTerminal(b);

    const current = await b.cashier.get("/terminals/current").set(T(t));
    expect(current.status, JSON.stringify(current.body)).toBe(200);
    expect(current.body.terminal).toMatchObject({ id: t.id, autoDrawer: true, drawerPin: "pin2" });
    expect(current.body.permissions).toEqual({ canOpenDrawer: false, canManage: false });
    expect((await b.manager.get("/terminals/current").set(T(t))).body.permissions).toEqual({
      canOpenDrawer: true,
      canManage: false,
    });

    const wrong = await b.cashier
      .get("/terminals/current")
      .set({ "X-Terminal-Key": `${t.id}.${"x".repeat(43)}` });
    expect(wrong.status).toBe(403);
    expect(wrong.body.error.code).toBe("terminal_not_recognized");
    expect((await b.cashier.get("/terminals/current")).body.error.code).toBe(
      "terminal_not_recognized",
    );

    // Another restaurant's staff with this terminal's key: not their terminal (RLS + branch check).
    const other = await branch();
    expect((await other.owner.get("/terminals/current").set(T(t))).status).toBe(403);
  });

  it("re-pairing moves the terminal to a new device; revoking ends it", async () => {
    const b = await branch();
    const t = await addTerminal(b);
    const paired = await b.owner.post(`/terminals/${t.id}/pair`);
    expect(paired.status).toBe(200);
    const fresh = { ...t, key: `${t.id}.${paired.body.secret as string}` };
    expect((await b.owner.get("/terminals/current").set(T(t))).status).toBe(403);
    expect((await b.owner.get("/terminals/current").set(T(fresh))).status).toBe(200);
    expect((await b.owner.del(`/terminals/${t.id}`)).status).toBe(204);
    expect((await b.owner.get("/terminals/current").set(T(fresh))).status).toBe(403);
    expect((await b.owner.get("/terminals")).body.terminals).toHaveLength(0);
    expect((await audits(b.f.tenantId, "pos_terminal.paired")).length).toBe(1);
    expect((await audits(b.f.tenantId, "pos_terminal.revoked")).length).toBe(1);
  });

  it("settings are validated against the printer's documented capabilities and persist", async () => {
    const b = await branch();
    const star = await addPrinter(b, "star_mc_print3");
    const browser = await addPrinter(b, "other_browser");
    const created = await b.owner.post("/terminals", { name: "Front" });
    const id = created.body.id as string;
    const base = {
      name: "Front",
      receiptPrinterId: star.id,
      autoPrint: true,
      autoDrawer: true,
      drawerConnection: "printer",
      drawerPin: "pin5",
      refundDrawer: false,
      version: 1,
    };
    const pin = await b.owner.put(`/terminals/${id}`, base);
    expect(pin.status).toBe(422);
    expect(pin.body.error.code).toBe("drawer_pin_unsupported");
    const dialog = await b.owner.put(`/terminals/${id}`, {
      ...base,
      receiptPrinterId: browser.id,
      drawerPin: "pin2",
    });
    expect(dialog.body.error.code).toBe("drawer_unsupported");
    // No drawer on a print-dialog printer is fine.
    expect(
      (
        await b.owner.put(`/terminals/${id}`, {
          ...base,
          receiptPrinterId: browser.id,
          drawerConnection: "none",
        })
      ).status,
    ).toBe(204);
    const stale = await b.owner.put(`/terminals/${id}`, { ...base, drawerPin: "pin2" });
    expect(stale.body.error.code).toBe("version_conflict");
    expect(
      (await b.manager.put(`/terminals/${id}`, { ...base, drawerPin: "pin2", version: 2 })).status,
    ).toBe(403);

    // A new session (app restart / sign in again) reads the same saved settings.
    const again = await loginStaff(h.app, b.f.users.owner.email, TEST_PASSWORD);
    expect((await again.get("/terminals")).body.terminals[0]).toMatchObject({
      id,
      receiptPrinterId: browser.id,
      drawerConnection: "none",
      version: 2,
    });
  });
});

describe("portable printers", () => {
  it("a printer without a drawer port cannot be given a drawer", async () => {
    const b = await branch();
    const printer = await addPrinter(b, "star_sm_l300_app", 58);
    const created = await b.owner.post("/terminals", { name: "Register 1" });
    const put = await b.owner.put(`/terminals/${created.body.id as string}`, {
      name: "Register 1",
      receiptPrinterId: printer.id,
      autoPrint: true,
      autoDrawer: true,
      drawerConnection: "printer",
      drawerPin: "pin2",
      refundDrawer: false,
      version: 1,
    });
    expect(put.status).toBe(422);
    expect(put.body.error.code).toBe("drawer_unsupported");
  });
});

describe("cash drawer after a cash payment (cloud printer)", () => {
  it("opens once: the Epson printer collects a pulse and confirms it; retries never add a second", async () => {
    const b = await branch();
    const printer = await addPrinter(b, "epson_tm_m30iii");
    const t = await addTerminal(b, { receiptPrinterId: printer.id });
    const s = await openTable(b);
    const key = randomUUID();
    const body = { amountReceivedYen: s.totalYen + 1000, expectedTotalYen: s.totalYen };
    const paid = await b.cashier.post(`/sessions/${s.sessionId}/checkout/cash`, body, {
      "Idempotency-Key": key,
      ...T(t),
    });
    expect(paid.status, JSON.stringify(paid.body)).toBe(201);
    expect(paid.body.hardware).toMatchObject({
      terminalId: t.id,
      autoPrint: true,
      drawerSkipped: null,
      drawer: { reason: "sale", channel: "cloud", state: "queued", pin: "pin2" },
    });
    const opId = paid.body.hardware.drawer.id as string;

    // Double tap / network retry with the same key: same payment, same drawer operation.
    const replay = await b.cashier.post(`/sessions/${s.sessionId}/checkout/cash`, body, {
      "Idempotency-Key": key,
      ...T(t),
    });
    expect(replay.status).toBe(201);
    expect(replay.headers["idempotent-replayed"]).toBe("true");
    expect(replay.body.hardware.drawer.id).toBe(opId);
    // A fresh key on the settled table is refused (session closed): still one drawer operation.
    expect((await pay(b.cashier, s, T(t))).status).toBe(409);
    expect(await drawerOps(b.f.tenantId)).toHaveLength(1);

    const poll = await epson(printer.token!, { ConnectionType: "GetRequest", ID: "x" });
    expect(poll.status).toBe(200);
    expect(poll.text).toContain('<pulse drawer="drawer_1" time="pulse_100"/>');
    expect(poll.text).not.toContain("<image");
    const jobId = /<printjobid>([^<]+)<\/printjobid>/.exec(poll.text)![1]!;
    expect((await b.cashier.get(`/drawer-operations/${opId}`)).body.state).toBe("sent");
    await epson(printer.token!, { ConnectionType: "SetResponse", ResponseFile: epsonOk(jobId) });
    expect((await b.cashier.get(`/drawer-operations/${opId}`)).body.state).toBe("confirmed");
    // Nothing more to collect.
    expect((await epson(printer.token!, { ConnectionType: "GetRequest" })).text).toBe("");

    const requested = await audits(b.f.tenantId, "cash_drawer.open_requested");
    expect(requested).toHaveLength(1);
    expect(requested[0]!.metadata).toMatchObject({
      reason: "sale",
      paymentId: paid.body.paymentId,
    });
  });

  it("concurrent duplicate payment events open the drawer once", async () => {
    const b = await branch();
    const printer = await addPrinter(b, "epson_tm_m30iii");
    const t = await addTerminal(b, { receiptPrinterId: printer.id });
    const s = await openTable(b);
    // Two cashiers / two tabs pay the same table at the same moment, plus a retry of each.
    const body = { amountReceivedYen: s.totalYen + 1000, expectedTotalYen: s.totalYen };
    const [k1, k2] = [randomUUID(), randomUUID()];
    const results = await Promise.all(
      [k1, k2, k1, k2].map((k) =>
        b.cashier.post(`/sessions/${s.sessionId}/checkout/cash`, body, {
          "Idempotency-Key": k,
          ...T(t),
        }),
      ),
    );
    const ok = results.filter((r) => r.status === 201);
    expect(ok.length).toBeGreaterThanOrEqual(1);
    expect(new Set(ok.map((r) => r.body.paymentId as string)).size).toBe(1);
    expect(await paymentCount(b.f.tenantId)).toBe(1);
    expect(await drawerOps(b.f.tenantId)).toHaveLength(1);
    const pulses = await asMigrator(b.f.tenantId, (db) =>
      db.selectFrom("print_jobs").select("id").where("kind", "=", "drawer").execute(),
    );
    expect(pulses).toHaveLength(1);
  });

  it("Star CloudPRNT opens the drawer through the job header; a pin-5 drawer is refused at setup", async () => {
    const b = await branch();
    const printer = await addPrinter(b, "star_tsp100iv");
    const t = await addTerminal(b, { receiptPrinterId: printer.id });
    const paid = await pay(b.cashier, await openTable(b), T(t));
    const opId = paid.body.hardware.drawer.id as string;
    const url = `/api/v1/cloudprint/star/${printer.token!}`;
    const poll = await request(h.app).post(url).send({ statusCode: "200%20OK" });
    expect(poll.body.jobReady).toBe(true);
    const job = await request(h.app).get(`${url}?token=${poll.body.jobToken as string}`);
    expect(job.status).toBe(200);
    expect(job.headers["x-star-cashdrawer"]).toBe("start");
    expect(job.headers["x-star-cut"]).toBe("none");
    // A second GET of the same drawer job is refused: a lost response is recovered by hand, never by re-sending.
    expect((await request(h.app).get(`${url}?token=${poll.body.jobToken as string}`)).status).toBe(
      404,
    );
    await request(h.app).delete(`${url}?code=200%20OK&token=${poll.body.jobToken as string}`);
    expect((await b.cashier.get(`/drawer-operations/${opId}`)).body.state).toBe("confirmed");
  });

  it("never opens without a registered terminal, for a refused payment, or when switched off", async () => {
    const b = await branch();
    const printer = await addPrinter(b, "epson_tm_m30iii");
    const t = await addTerminal(b, { receiptPrinterId: printer.id });

    // Not a terminal (an ordinary device): the payment works exactly as before, nothing for hardware.
    const plain = await pay(b.cashier, await openTable(b, 0));
    expect(plain.status).toBe(201);
    expect(plain.body.hardware).toBeUndefined();
    // A forged / stale key never blocks the payment.
    const forged = await pay(b.cashier, await openTable(b, 1), {
      "X-Terminal-Key": `${t.id}.${"y".repeat(43)}`,
    });
    expect(forged.status).toBe(201);
    expect(forged.body.hardware).toBeUndefined();
    // A refused payment (not enough cash) opens nothing.
    const short = await openTable(b, 2);
    const refused = await pay(b.cashier, short, T(t), short.totalYen - 1);
    expect(refused.status).toBe(422);
    expect(await drawerOps(b.f.tenantId)).toHaveLength(0);

    // Automatic opening switched off.
    await b.owner.put(`/terminals/${t.id}`, {
      name: "Register 1",
      receiptPrinterId: printer.id,
      autoPrint: false,
      autoDrawer: false,
      drawerConnection: "printer",
      drawerPin: "pin2",
      refundDrawer: false,
      version: t.version,
    });
    const off = await pay(b.cashier, short, T(t));
    expect(off.status).toBe(201);
    expect(off.body.hardware).toMatchObject({
      drawer: null,
      drawerSkipped: "auto_off",
      autoPrint: false,
    });
    expect(await drawerOps(b.f.tenantId)).toHaveLength(0);
  });

  it("a hardware problem never fails or repeats the payment (its printer was removed)", async () => {
    const b = await branch();
    const printer = await addPrinter(b, "epson_tm_m30iii");
    const t = await addTerminal(b, { receiptPrinterId: printer.id });
    expect((await b.owner.del(`/printers/${printer.id}`)).status).toBe(204);
    const s = await openTable(b);
    const paid = await pay(b.cashier, s, T(t));
    expect(paid.status).toBe(201);
    expect(paid.body.hardware).toMatchObject({ drawer: null, drawerSkipped: "no_printer" });
    expect(await paymentCount(b.f.tenantId)).toBe(1);
  });

  it("a drawer command the printer did not collect in time fails and is never delivered late", async () => {
    const b = await branch();
    const printer = await addPrinter(b, "epson_tm_m30iii");
    const t = await addTerminal(b, { receiptPrinterId: printer.id });
    const paid = await pay(b.cashier, await openTable(b), T(t));
    const opId = paid.body.hardware.drawer.id as string;
    await asMigrator(b.f.tenantId, (db) =>
      db
        .updateTable("print_jobs")
        .set({ created_at: sql`now() - interval '2 minutes'` })
        .where("tenant_id", "=", b.f.tenantId)
        .where("kind", "=", "drawer")
        .execute(),
    );
    // The printer comes back online two minutes later: no pulse.
    expect((await epson(printer.token!, { ConnectionType: "GetRequest" })).text).toBe("");
    const op = (await b.cashier.get(`/drawer-operations/${opId}`)).body;
    expect(op).toMatchObject({ state: "failed", error: "not_collected" });
  });

  it("a collected but unconfirmed drawer command becomes unknown and is never re-sent", async () => {
    const b = await branch();
    const printer = await addPrinter(b, "epson_tm_m30iii");
    const t = await addTerminal(b, { receiptPrinterId: printer.id });
    const paid = await pay(b.cashier, await openTable(b), T(t));
    const opId = paid.body.hardware.drawer.id as string;
    expect((await epson(printer.token!, { ConnectionType: "GetRequest" })).text).toContain(
      "<pulse",
    );
    await asMigrator(b.f.tenantId, (db) =>
      db
        .updateTable("print_jobs")
        .set({ sent_at: sql`now() - interval '5 minutes'` })
        .where("tenant_id", "=", b.f.tenantId)
        .execute(),
    );
    // A receipt job would be offered again here; the drawer command is not.
    expect((await epson(printer.token!, { ConnectionType: "GetRequest" })).text).toBe("");
    expect((await b.cashier.get(`/drawer-operations/${opId}`)).body.state).toBe("unknown");

    // Recovery is a deliberate, authorized, audited manual opening.
    const byCashier = await b.cashier.post(
      "/terminals/current/drawer/open",
      { reason: "recovery", recoveryOf: opId },
      T(t),
    );
    expect(byCashier.status).toBe(403);
    const recovered = await b.manager.post(
      "/terminals/current/drawer/open",
      { reason: "recovery", recoveryOf: opId, note: "drawer stayed shut" },
      T(t),
    );
    expect(recovered.status, JSON.stringify(recovered.body)).toBe(201);
    expect(recovered.body).toMatchObject({ reason: "recovery", state: "queued" });
    expect((await epson(printer.token!, { ConnectionType: "GetRequest" })).text).toContain(
      "<pulse",
    );
    const audit = (await audits(b.f.tenantId, "cash_drawer.open_requested")).find(
      (a) => a.target_id === recovered.body.id,
    );
    expect(audit?.metadata).toMatchObject({ reason: "recovery", recoveryOf: opId });
  });
});

describe("manual drawer opening", () => {
  it("needs the permission AND a registered terminal; refunds need the terminal setting; rate limited", async () => {
    const b = await branch();
    const printer = await addPrinter(b, "epson_tm_t88vii");
    const t = await addTerminal(b, { receiptPrinterId: printer.id, drawerPin: "pin5" });
    expect(
      (await b.cashier.post("/terminals/current/drawer/open", { reason: "manual" }, T(t))).status,
    ).toBe(403);
    const noTerminal = await b.manager.post("/terminals/current/drawer/open", { reason: "manual" });
    expect(noTerminal.body.error.code).toBe("terminal_not_recognized");
    const refund = await b.manager.post(
      "/terminals/current/drawer/open",
      { reason: "refund" },
      T(t),
    );
    expect(refund.body.error.code).toBe("refund_drawer_disabled");
    // Recovery of something that worked is refused.
    const manual = await b.manager.post(
      "/terminals/current/drawer/open",
      { reason: "manual", note: "change for the float" },
      T(t),
    );
    expect(manual.status, JSON.stringify(manual.body)).toBe(201);
    expect(manual.body.pin).toBe("pin5");
    const poll = await epson(printer.token!, { ConnectionType: "GetRequest" });
    expect(poll.text).toContain('<pulse drawer="drawer_2" time="pulse_100"/>');
    const jobId = /<printjobid>([^<]+)<\/printjobid>/.exec(poll.text)![1]!;
    await epson(printer.token!, { ConnectionType: "SetResponse", ResponseFile: epsonOk(jobId) });
    const notRecoverable = await b.manager.post(
      "/terminals/current/drawer/open",
      { reason: "recovery", recoveryOf: manual.body.id },
      T(t),
    );
    expect(notRecoverable.body.error.code).toBe("not_recoverable");
    expect(
      (await b.manager.post("/terminals/current/drawer/open", { reason: "test" }, T(t))).status,
    ).toBe(201);
    // Fixed reasons only, no command bytes accepted.
    expect(
      (
        await b.manager.post(
          "/terminals/current/drawer/open",
          { reason: "manual", command: "1b700019fa" },
          T(t),
        )
      ).status,
    ).toBe(400);
    // 4 per minute per terminal in this harness: manual, test, (refused attempts count too).
    let limited = false;
    for (let i = 0; i < 4; i++) {
      const r = await b.manager.post("/terminals/current/drawer/open", { reason: "test" }, T(t));
      if (r.status === 429) limited = true;
    }
    expect(limited).toBe(true);
  });
});

describe("drawer through the tablet (maker app / serial port)", () => {
  it("the operation is claimed once by its own terminal and reported forward only", async () => {
    const b = await branch();
    const printer = await addPrinter(b, "star_mc_print3_app");
    const t = await addTerminal(b, { receiptPrinterId: printer.id });
    const other = await addTerminal(b, { receiptPrinterId: printer.id });
    const paid = await pay(b.cashier, await openTable(b), T(t));
    expect(paid.body.hardware.drawer).toMatchObject({ channel: "device_app", state: "queued" });
    const opId = paid.body.hardware.drawer.id as string;

    expect((await b.cashier.post(`/drawer-operations/${opId}/claim`, {}, T(other))).status).toBe(
      404,
    );
    const first = await b.cashier.post(`/drawer-operations/${opId}/claim`, {}, T(t));
    expect(first.body).toMatchObject({ claimed: true, operation: { state: "processing" } });
    // A reload, a second tab or a double tap: not claimed again, so the app is not opened again.
    const second = await b.cashier.post(`/drawer-operations/${opId}/claim`, {}, T(t));
    expect(second.body.claimed).toBe(false);

    expect(
      (await b.cashier.post(`/drawer-operations/${opId}/report`, { state: "sent" }, T(other)))
        .status,
    ).toBe(404);
    expect(
      (await b.cashier.post(`/drawer-operations/${opId}/report`, { state: "sent" }, T(t))).body
        .state,
    ).toBe("sent");
    expect(
      (await b.cashier.post(`/drawer-operations/${opId}/report`, { state: "confirmed" }, T(t))).body
        .state,
    ).toBe("confirmed");
    const late = await b.cashier.post(
      `/drawer-operations/${opId}/report`,
      { state: "failed" },
      T(t),
    );
    expect(late.body.error.code).toBe("invalid_transition");

    // Each terminal sees only its own operations.
    expect(
      (await b.cashier.get("/terminals/current").set(T(other))).body.recentDrawerOperations,
    ).toHaveLength(0);
    expect(
      (await b.cashier.get("/terminals/current").set(T(t))).body.recentDrawerOperations,
    ).toHaveLength(1);
  });

  it("an operation nobody executed in time can no longer be claimed", async () => {
    const b = await branch();
    const printer = await addPrinter(b, "other_escpos_serial");
    const t = await addTerminal(b, { receiptPrinterId: printer.id });
    const paid = await pay(b.cashier, await openTable(b), T(t));
    expect(paid.body.hardware.drawer.channel).toBe("serial");
    await asMigrator(b.f.tenantId, (db) =>
      db
        .updateTable("drawer_operations")
        .set({ created_at: sql`now() - interval '10 minutes'` })
        .where("tenant_id", "=", b.f.tenantId)
        .execute(),
    );
    const claim = await b.cashier.post(
      `/drawer-operations/${paid.body.hardware.drawer.id as string}/claim`,
      {},
      T(t),
    );
    expect(claim.body).toMatchObject({ claimed: false, operation: { state: "failed" } });
  });

  it("SII URL Print Agent opens the drawer only with a receipt: never alone, never without auto print", async () => {
    const b = await branch();
    const printer = await addPrinter(b, "sii_rp_f10");
    const t = await addTerminal(b, { receiptPrinterId: printer.id });
    const paid = await pay(b.cashier, await openTable(b), T(t));
    expect(paid.status).toBe(201);
    // With auto print on, the sale's drawer travels with the printed receipt (Drawer=yes).
    expect(paid.body.hardware.drawer).toMatchObject({ channel: "device_app", reason: "sale" });
    const manual = await b.manager.post(
      "/terminals/current/drawer/open",
      { reason: "manual" },
      T(t),
    );
    expect(manual.status).toBe(422);
    expect(manual.body.error.code).toBe("drawer_needs_print");

    const off = await b.owner.put(`/terminals/${t.id}`, {
      name: "Register 1",
      receiptPrinterId: printer.id,
      autoPrint: false,
      autoDrawer: true,
      drawerConnection: "printer",
      drawerPin: "pin2",
      refundDrawer: false,
      version: t.version,
    });
    expect(off.status).toBe(204);
    const again = await pay(b.cashier, await openTable(b, 1), T(t));
    expect(again.status).toBe(201);
    expect(again.body.hardware).toMatchObject({ drawer: null, drawerSkipped: "unsupported" });
    expect(await paymentCount(b.f.tenantId)).toBe(2);
  });

  it("cash collected for an online order opens the drawer of the terminal that took it", async () => {
    const b = await branch({ online: true });
    const printer = await addPrinter(b, "epson_tm_m30iii");
    const t = await addTerminal(b, { receiptPrinterId: printer.id });
    const shop = storefront(h.app, b.f.storeToken!);
    const placed = await shop.submit(
      await shop.body("pickup", [{ menuItemId: b.f.menu[0]!.id, quantity: 2 }]),
    );
    expect(placed.status, JSON.stringify(placed.body)).toBe(201);
    const id = placed.body.onlineOrderId as string;
    expect((await b.owner.post(`/online-orders/${id}/accept`)).status).toBe(200);
    const paid = await b.cashier.post(
      `/online-orders/${id}/payments/cash`,
      { amountReceivedYen: placed.body.totalYen, expectedTotalYen: placed.body.totalYen },
      { ...idem(), ...T(t) },
    );
    expect(paid.status, JSON.stringify(paid.body)).toBe(201);
    expect(paid.body.hardware.drawer).toMatchObject({ reason: "sale", channel: "cloud" });
  });
});

describe("receipt prints and reprints", () => {
  it("the first print is the original, later ones are numbered reprints; no payment, no drawer", async () => {
    const b = await branch();
    const printer = await addPrinter(b, "epson_tm_m30iii");
    const t = await addTerminal(b, { receiptPrinterId: printer.id });
    const paid = await pay(b.cashier, await openTable(b), T(t));
    const receiptId = paid.body.receiptId as string;

    const original = await b.cashier.post(
      `/receipts/${receiptId}/prints`,
      { channel: "cloud", printerId: printer.id, auto: true },
      T(t),
    );
    expect(original.status, JSON.stringify(original.body)).toBe(201);
    expect(original.body).toMatchObject({
      kind: "original",
      copyNo: 0,
      auto: true,
      state: "queued",
    });
    // The automatic print never happens twice (reload of the receipt screen after payment).
    const again = await b.cashier.post(
      `/receipts/${receiptId}/prints`,
      { channel: "cloud", printerId: printer.id, auto: true },
      T(t),
    );
    expect(again.body.error.code).toBe("already_auto_printed");

    const job = await b.cashier.post(`/printers/${printer.id}/jobs`, {
      kind: "receipt",
      receiptId,
      receiptPrintId: original.body.id,
      ...raster(),
    });
    expect(job.status, JSON.stringify(job.body)).toBe(201);
    // The same print record cannot take a second job.
    expect(
      (
        await b.cashier.post(`/printers/${printer.id}/jobs`, {
          kind: "receipt",
          receiptId,
          receiptPrintId: original.body.id,
          ...raster(),
        })
      ).status,
    ).toBe(409);

    await agePrints(b.f.tenantId);
    const reprint = await b.cashier.post(`/receipts/${receiptId}/prints`, {
      channel: "cloud",
      printerId: printer.id,
    });
    expect(reprint.body).toMatchObject({ kind: "reprint", copyNo: 1 });
    await b.cashier.post(`/printers/${printer.id}/jobs`, {
      kind: "receipt",
      receiptId,
      receiptPrintId: reprint.body.id,
      ...raster(),
    });
    await agePrints(b.f.tenantId);
    const dialog = await b.cashier.post(`/receipts/${receiptId}/prints`, { channel: "dialog" });
    expect(dialog.body).toMatchObject({ kind: "reprint", copyNo: 2, state: "sent" });

    // The printer collects the drawer pulse first, then the two receipts: neither receipt carries a pulse.
    const collected: string[] = [];
    for (let i = 0; i < 4; i++) {
      const poll = await epson(printer.token!, { ConnectionType: "GetRequest" });
      if (!poll.text) break;
      collected.push(poll.text);
    }
    expect(collected).toHaveLength(3);
    expect(collected[0]).toContain("<pulse");
    expect(collected.slice(1).every((x) => x.includes("<image") && !x.includes("<pulse"))).toBe(
      true,
    );

    const receipt = (await b.cashier.get(`/receipts/${receiptId}`)).body;
    expect(receipt.prints.map((p: { kind: string }) => p.kind)).toEqual([
      "original",
      "reprint",
      "reprint",
    ]);
    expect(await drawerOps(b.f.tenantId)).toHaveLength(1);
    expect(await paymentCount(b.f.tenantId)).toBe(1);
    const reprinted = await audits(b.f.tenantId, "receipt.reprinted");
    expect(reprinted.map((a) => (a.metadata as { copyNo: number }).copyNo).sort()).toEqual([1, 2]);
  });

  it("an original the printer reported as failed is printed again as the original", async () => {
    const b = await branch();
    const printer = await addPrinter(b, "epson_tm_m30iii");
    const paid = await pay(b.cashier, await openTable(b));
    const receiptId = paid.body.receiptId as string;
    const first = await b.cashier.post(`/receipts/${receiptId}/prints`, {
      channel: "cloud",
      printerId: printer.id,
    });
    await b.cashier.post(`/printers/${printer.id}/jobs`, {
      kind: "receipt",
      receiptId,
      receiptPrintId: first.body.id,
      ...raster(),
    });
    const poll = await epson(printer.token!, { ConnectionType: "GetRequest" });
    const jobId = /<printjobid>([^<]+)<\/printjobid>/.exec(poll.text)![1]!;
    await epson(printer.token!, {
      ConnectionType: "SetResponse",
      ResponseFile: `<ePOSPrint><Parameter><printjobid>${jobId}</printjobid></Parameter><PrintResponse><response success="false" code="EPTR_REC_EMPTY" status="0"/></PrintResponse></ePOSPrint>`,
    });
    const prints = (await b.cashier.get(`/receipts/${receiptId}`)).body.prints;
    expect(prints[0]).toMatchObject({ state: "failed", error: "EPTR_REC_EMPTY" });
    const retry = await b.cashier.post(`/receipts/${receiptId}/prints`, {
      channel: "cloud",
      printerId: printer.id,
    });
    expect(retry.body).toMatchObject({ kind: "original", copyNo: 0 });
  });

  it("older clients that queue a receipt without a print record still get one", async () => {
    const b = await branch();
    const printer = await addPrinter(b, "star_mc_print3");
    const paid = await pay(b.cashier, await openTable(b));
    const job = await b.cashier.post(`/printers/${printer.id}/jobs`, {
      kind: "receipt",
      receiptId: paid.body.receiptId,
      ...raster(),
    });
    expect(job.status).toBe(201);
    const url = `/api/v1/cloudprint/star/${printer.token!}`;
    const poll = await request(h.app).post(url).send({ statusCode: "200%20OK" });
    const got = await request(h.app).get(`${url}?token=${poll.body.jobToken as string}`);
    // A receipt never opens a Star drawer, whatever the printer's own default is.
    expect(got.headers["x-star-cashdrawer"]).toBe("none");
    const prints = (await b.cashier.get(`/receipts/${paid.body.receiptId as string}`)).body.prints;
    expect(prints).toHaveLength(1);
    expect(prints[0]).toMatchObject({ kind: "original", state: "sent" });
  });

  it("device-printed receipts are reported by the device; the history lists receipts newest first", async () => {
    const b = await branch();
    const app = await addPrinter(b, "star_mc_print3_app");
    const first = await pay(b.cashier, await openTable(b, 0));
    const second = await pay(b.cashier, await openTable(b, 1));
    const print = await b.cashier.post(`/receipts/${first.body.receiptId as string}/prints`, {
      channel: "device_app",
      printerId: app.id,
    });
    expect(print.body.state).toBe("processing");
    const reported = await b.cashier.post(`/receipt-prints/${print.body.id as string}/report`, {
      state: "confirmed",
    });
    expect(reported.body.state).toBe("confirmed");

    const page1 = await b.cashier.get("/receipts?limit=1");
    expect(page1.status).toBe(200);
    expect(page1.body.receipts).toHaveLength(1);
    expect(page1.body.receipts[0]).toMatchObject({
      id: second.body.receiptId,
      printCount: 0,
      paymentMethod: "cash",
    });
    const page2 = await b.cashier.get(
      `/receipts?limit=1&before=${page1.body.nextCursor as string}`,
    );
    expect(page2.body.receipts[0]).toMatchObject({
      id: first.body.receiptId,
      printCount: 1,
      lastPrintState: "confirmed",
    });
    expect(page2.body.nextCursor).toBeNull();
    // Another restaurant sees none of it.
    const other = await branch();
    expect((await other.cashier.get("/receipts")).body.receipts).toHaveLength(0);
    expect((await other.cashier.get(`/receipts/${first.body.receiptId as string}`)).status).toBe(
      404,
    );
  });
});

// ------------------------------------------------------------------------------------------------ hardening (review)

describe("acceptance review: payment replays, isolation, callbacks, late results", () => {
  it("a replay of an old payment never creates a new drawer opening (stale), and never a second payment", async () => {
    const b = await branch();
    const printer = await addPrinter(b, "epson_tm_m30iii");
    const t = await addTerminal(b, { receiptPrinterId: printer.id });
    const s = await openTable(b);
    const key = randomUUID();
    const body = { amountReceivedYen: s.totalYen + 1000, expectedTotalYen: s.totalYen };
    // Paid from a device that was not (yet) sending its terminal key: no drawer.
    const first = await b.cashier.post(`/sessions/${s.sessionId}/checkout/cash`, body, {
      "Idempotency-Key": key,
    });
    expect(first.status).toBe(201);
    expect(first.body.hardware).toBeUndefined();
    await asMigrator(b.f.tenantId, (db) =>
      db
        .updateTable("payments")
        .set({ created_at: sql`now() - interval '10 minutes'` })
        .where("tenant_id", "=", b.f.tenantId)
        .execute(),
    );
    // Ten minutes later the same request is replayed from the register (reload, network retry).
    const replay = await b.cashier.post(`/sessions/${s.sessionId}/checkout/cash`, body, {
      "Idempotency-Key": key,
      ...T(t),
    });
    expect(replay.status).toBe(201);
    expect(replay.body.paymentId).toBe(first.body.paymentId);
    expect(replay.body.hardware).toMatchObject({ drawer: null, drawerSkipped: "stale" });
    expect(await drawerOps(b.f.tenantId)).toHaveLength(0);
    expect(await paymentCount(b.f.tenantId)).toBe(1);
    expect((await epson(printer.token!, { ConnectionType: "GetRequest" })).text).toBe("");
  });

  it("a replay within the window returns the one drawer opening the payment already has", async () => {
    const b = await branch();
    const printer = await addPrinter(b, "epson_tm_m30iii");
    const t = await addTerminal(b, { receiptPrinterId: printer.id });
    const s = await openTable(b);
    const headers = { "Idempotency-Key": randomUUID(), ...T(t) };
    const body = { amountReceivedYen: s.totalYen, expectedTotalYen: s.totalYen };
    const a = await b.cashier.post(`/sessions/${s.sessionId}/checkout/cash`, body, headers);
    // Browser refresh: the page resends the same payment request.
    const again = await b.cashier.post(`/sessions/${s.sessionId}/checkout/cash`, body, headers);
    expect(again.body.hardware.drawer.id).toBe(a.body.hardware.drawer.id);
    expect(await drawerOps(b.f.tenantId)).toHaveLength(1);
  });

  it("another restaurant's terminal key, drawer operations and receipt prints are invisible and unusable", async () => {
    const a = await branch();
    const other = await branch();
    const printer = await addPrinter(a, "star_mc_print3_app");
    const t = await addTerminal(a, { receiptPrinterId: printer.id });
    const paid = await pay(a.cashier, await openTable(a), T(t));
    const opId = paid.body.hardware.drawer.id as string;
    const print = await a.cashier.post(
      `/receipts/${paid.body.receiptId as string}/prints`,
      { channel: "device_app", printerId: printer.id },
      T(t),
    );
    expect(print.status).toBe(201);

    // Restaurant B's staff presenting restaurant A's terminal key: not a terminal of their branch.
    expect((await other.owner.get("/terminals/current").set(T(t))).status).toBe(403);
    expect(
      (await other.manager.post("/terminals/current/drawer/open", { reason: "manual" }, T(t)))
        .status,
    ).toBe(403);
    expect((await other.cashier.get(`/drawer-operations/${opId}`)).status).toBe(404);
    expect((await other.cashier.post(`/drawer-operations/${opId}/claim`, {}, T(t))).status).toBe(
      403,
    );
    expect(
      (
        await other.cashier.post(
          `/receipt-prints/${print.body.id as string}/report`,
          { state: "confirmed" },
          T(t),
        )
      ).status,
    ).toBe(404);
    expect(
      (
        await other.owner.put(`/terminals/${t.id}`, {
          name: "x",
          receiptPrinterId: null,
          autoPrint: true,
          autoDrawer: false,
          drawerConnection: "none",
          drawerPin: "pin2",
          refundDrawer: false,
          version: t.version,
        })
      ).status,
    ).toBe(404);
    // Nothing of A changed.
    expect((await drawerOps(a.f.tenantId))[0]).toMatchObject({ state: "queued" });
  });

  it("device reports: only the terminal that printed may report, and nothing that cannot confirm is 'confirmed'", async () => {
    const b = await branch();
    const passprnt = await addPrinter(b, "star_mc_print3_app");
    const rawbt = await addPrinter(b, "other_rawbt");
    const serial = await addPrinter(b, "other_escpos_serial");
    const t = await addTerminal(b, { receiptPrinterId: passprnt.id });
    const other = await addTerminal(b, { receiptPrinterId: passprnt.id });
    const paid = await pay(b.cashier, await openTable(b), T(t));
    const receiptId = paid.body.receiptId as string;
    const print = await b.cashier.post(
      `/receipts/${receiptId}/prints`,
      { channel: "device_app", printerId: passprnt.id },
      T(t),
    );
    const url = `/receipt-prints/${print.body.id as string}/report`;
    // A forged or replayed callback from another register, or from a device that is no register.
    expect((await b.cashier.post(url, { state: "confirmed" }, T(other))).status).toBe(403);
    expect((await b.cashier.post(url, { state: "confirmed" })).status).toBe(403);
    expect((await b.cashier.post(url, { state: "confirmed" }, T(t))).body.state).toBe("confirmed");
    // A replay of the same callback after it settled.
    expect((await b.cashier.post(url, { state: "failed" }, T(t))).body.error.code).toBe(
      "invalid_transition",
    );

    // RawBT and serial lines never report a result: "confirmed" is refused, "sent" is the most they get.
    await agePrints(b.f.tenantId);
    for (const p of [rawbt, serial]) {
      const r = await b.cashier.post(
        `/receipts/${receiptId}/prints`,
        { channel: p === rawbt ? "device_app" : "serial", printerId: p.id },
        T(t),
      );
      expect(r.status, JSON.stringify(r.body)).toBe(201);
      const rep = `/receipt-prints/${r.body.id as string}/report`;
      expect((await b.cashier.post(rep, { state: "confirmed" }, T(t))).body.error.code).toBe(
        "cannot_confirm",
      );
      expect((await b.cashier.post(rep, { state: "sent" }, T(t))).body.state).toBe("sent");
      await agePrints(b.f.tenantId);
    }
    // The print dialog never reports anything.
    const dialog = await b.cashier.post(`/receipts/${receiptId}/prints`, { channel: "dialog" });
    expect(
      (
        await b.cashier.post(`/receipt-prints/${dialog.body.id as string}/report`, {
          state: "confirmed",
        })
      ).status,
    ).toBe(409);
    // A non-dialog print always names its printer.
    expect(
      (await b.cashier.post(`/receipts/${receiptId}/prints`, { channel: "device_app" })).status,
    ).toBe(400);

    // Drawer on a serial line: claimed and reported "sent"; "confirmed" refused.
    const serialTerm = await addTerminal(b, { receiptPrinterId: serial.id });
    const p2 = await pay(b.cashier, await openTable(b, 1), T(serialTerm));
    const op = p2.body.hardware.drawer.id as string;
    await b.cashier.post(`/drawer-operations/${op}/claim`, {}, T(serialTerm));
    expect(
      (
        await b.cashier.post(
          `/drawer-operations/${op}/report`,
          { state: "confirmed" },
          T(serialTerm),
        )
      ).body.error.code,
    ).toBe("cannot_confirm");
  });

  it("a device's late acknowledgment is recorded (unknown → confirmed) and audited; it sends nothing", async () => {
    const b = await branch();
    const printer = await addPrinter(b, "star_mc_print3_app");
    const t = await addTerminal(b, { receiptPrinterId: printer.id });
    const paid = await pay(b.cashier, await openTable(b), T(t));
    const opId = paid.body.hardware.drawer.id as string;
    await b.cashier.post(`/drawer-operations/${opId}/claim`, {}, T(t));
    await asMigrator(b.f.tenantId, (db) =>
      db
        .updateTable("drawer_operations")
        .set({ updated_at: sql`now() - interval '5 minutes'` })
        .where("tenant_id", "=", b.f.tenantId)
        .execute(),
    );
    expect((await b.cashier.get(`/drawer-operations/${opId}`)).body).toMatchObject({
      state: "unknown",
      error: "no_report",
    });
    // The app returns to the page five minutes later with its result.
    const late = await b.cashier.post(
      `/drawer-operations/${opId}/report`,
      { state: "confirmed" },
      T(t),
    );
    expect(late.body.state).toBe("confirmed");
    const audit = await audits(b.f.tenantId, "cash_drawer.late_report");
    expect(audit.map((a) => a.target_id)).toEqual([opId]);
    // Still the one operation; it cannot be claimed (and so sent) again.
    expect((await b.cashier.post(`/drawer-operations/${opId}/claim`, {}, T(t))).body.claimed).toBe(
      false,
    );
    expect(await drawerOps(b.f.tenantId)).toHaveLength(1);
  });

  it("a cloud printer's late result for an unconfirmed drawer command is recorded and never re-sent", async () => {
    const b = await branch();
    const printer = await addPrinter(b, "epson_tm_m30iii");
    const t = await addTerminal(b, { receiptPrinterId: printer.id });
    const paid = await pay(b.cashier, await openTable(b), T(t));
    const opId = paid.body.hardware.drawer.id as string;
    const poll = await epson(printer.token!, { ConnectionType: "GetRequest" });
    const jobId = /<printjobid>([^<]+)<\/printjobid>/.exec(poll.text)![1]!;
    // The printer drops off the network before answering (Wi-Fi lost).
    await asMigrator(b.f.tenantId, (db) =>
      db
        .updateTable("print_jobs")
        .set({ sent_at: sql`now() - interval '5 minutes'` })
        .where("tenant_id", "=", b.f.tenantId)
        .execute(),
    );
    expect((await b.cashier.get(`/drawer-operations/${opId}`)).body.state).toBe("unknown");
    // It reconnects: the command is not offered again; then it delivers its stored result.
    expect((await epson(printer.token!, { ConnectionType: "GetRequest" })).text).toBe("");
    await epson(printer.token!, { ConnectionType: "SetResponse", ResponseFile: epsonOk(jobId) });
    expect((await b.cashier.get(`/drawer-operations/${opId}`)).body.state).toBe("confirmed");
    expect((await epson(printer.token!, { ConnectionType: "GetRequest" })).text).toBe("");
  });

  it("a printer that was offline gets its queued receipt once on reconnection, but no drawer command after expiry", async () => {
    const b = await branch();
    const printer = await addPrinter(b, "epson_tm_m30iii");
    const t = await addTerminal(b, { receiptPrinterId: printer.id });
    const paid = await pay(b.cashier, await openTable(b), T(t));
    const print = await b.cashier.post(
      `/receipts/${paid.body.receiptId as string}/prints`,
      { channel: "cloud", printerId: printer.id, auto: true },
      T(t),
    );
    await b.cashier.post(`/printers/${printer.id}/jobs`, {
      kind: "receipt",
      receiptId: paid.body.receiptId,
      receiptPrintId: print.body.id,
      ...raster(),
    });
    // Offline for two minutes: past the drawer expiry, within the receipt's.
    await asMigrator(b.f.tenantId, (db) =>
      db
        .updateTable("print_jobs")
        .set({ created_at: sql`now() - interval '2 minutes'` })
        .where("tenant_id", "=", b.f.tenantId)
        .execute(),
    );
    const got = await epson(printer.token!, { ConnectionType: "GetRequest" });
    expect(got.text).toContain("<image");
    expect(got.text).not.toContain("<pulse");
    expect((await epson(printer.token!, { ConnectionType: "GetRequest" })).text).toBe("");
    expect(
      (await b.cashier.get(`/drawer-operations/${paid.body.hardware.drawer.id as string}`)).body,
    ).toMatchObject({ state: "failed", error: "not_collected" });
  });

  it("a double tap on reprint makes one reprint; a deliberate second reprint later is allowed", async () => {
    const b = await branch();
    const printer = await addPrinter(b, "epson_tm_m30iii");
    const paid = await pay(b.cashier, await openTable(b));
    const receiptId = paid.body.receiptId as string;
    await b.cashier.post(`/receipts/${receiptId}/prints`, {
      channel: "cloud",
      printerId: printer.id,
    });
    await agePrints(b.f.tenantId);
    const taps = await Promise.all(
      [0, 1].map(() =>
        b.cashier.post(`/receipts/${receiptId}/prints`, {
          channel: "cloud",
          printerId: printer.id,
        }),
      ),
    );
    expect(taps.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(taps.find((r) => r.status === 409)!.body.error.code).toBe("print_in_progress");
    await agePrints(b.f.tenantId);
    const later = await b.cashier.post(`/receipts/${receiptId}/prints`, {
      channel: "cloud",
      printerId: printer.id,
    });
    expect(later.body).toMatchObject({ kind: "reprint", copyNo: 2 });
    expect(await drawerOps(b.f.tenantId)).toHaveLength(0);
  });

  it("recovery: only this register's operation, and only once until that recovery failed", async () => {
    const b = await branch();
    const printer = await addPrinter(b, "epson_tm_m30iii");
    const t = await addTerminal(b, { receiptPrinterId: printer.id });
    const other = await addTerminal(b, { receiptPrinterId: printer.id });
    const paid = await pay(b.cashier, await openTable(b), T(t));
    const opId = paid.body.hardware.drawer.id as string;
    await asMigrator(b.f.tenantId, (db) =>
      db
        .updateTable("print_jobs")
        .set({ created_at: sql`now() - interval '5 minutes'` })
        .where("tenant_id", "=", b.f.tenantId)
        .execute(),
    );
    expect((await b.cashier.get(`/drawer-operations/${opId}`)).body.state).toBe("failed");
    const fromOther = await b.manager.post(
      "/terminals/current/drawer/open",
      { reason: "recovery", recoveryOf: opId },
      T(other),
    );
    expect(fromOther.body.error.code).toBe("not_recoverable");
    const [r1, r2] = await Promise.all(
      [0, 1].map(() =>
        b.manager.post(
          "/terminals/current/drawer/open",
          { reason: "recovery", recoveryOf: opId },
          T(t),
        ),
      ),
    );
    expect([r1!.status, r2!.status].sort()).toEqual([201, 409]);
    // The first recovery fails (never collected): a new one may be requested.
    await asMigrator(b.f.tenantId, (db) =>
      db
        .updateTable("print_jobs")
        .set({ created_at: sql`now() - interval '5 minutes'` })
        .where("tenant_id", "=", b.f.tenantId)
        .execute(),
    );
    const r3 = await b.manager.post(
      "/terminals/current/drawer/open",
      { reason: "recovery", recoveryOf: opId },
      T(t),
    );
    expect(r3.status, JSON.stringify(r3.body)).toBe(201);
  });

  it("online orders print no receipt: the plan never prints, and a print-only drawer (SII) is not used", async () => {
    const b = await branch({ online: true });
    const sii = await addPrinter(b, "sii_rp_f10");
    const t = await addTerminal(b, { receiptPrinterId: sii.id });
    const shop = storefront(h.app, b.f.storeToken!);
    const placed = await shop.submit(
      await shop.body("pickup", [{ menuItemId: b.f.menu[0]!.id, quantity: 2 }]),
    );
    expect(placed.status, JSON.stringify(placed.body)).toBe(201);
    const id = placed.body.onlineOrderId as string;
    await b.owner.post(`/online-orders/${id}/accept`);
    const paid = await b.cashier.post(
      `/online-orders/${id}/payments/cash`,
      { amountReceivedYen: placed.body.totalYen, expectedTotalYen: placed.body.totalYen },
      { ...idem(), ...T(t) },
    );
    expect(paid.status, JSON.stringify(paid.body)).toBe(201);
    expect(paid.body.hardware).toMatchObject({
      autoPrint: false,
      drawer: null,
      drawerSkipped: "unsupported",
    });
    expect(await drawerOps(b.f.tenantId)).toHaveLength(0);
  });

  it("Star TSP650II (CloudPRNT interface) can be given a drawer; it opens through X-Star-CashDrawer", async () => {
    const b = await branch();
    const printer = await addPrinter(b, "star_tsp650ii");
    const t = await addTerminal(b, { receiptPrinterId: printer.id });
    const paid = await pay(b.cashier, await openTable(b), T(t));
    expect(paid.body.hardware.drawer).toMatchObject({ channel: "cloud", pin: "pin2" });
    const url = `/api/v1/cloudprint/star/${printer.token!}`;
    const poll = await request(h.app).post(url).send({ statusCode: "200%20OK" });
    const got = await request(h.app).get(`${url}?token=${poll.body.jobToken as string}`);
    expect(got.headers["x-star-cashdrawer"]).toBe("start");
  });
});
