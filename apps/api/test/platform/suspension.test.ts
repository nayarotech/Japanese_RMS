/**
 * Central restaurant-suspension enforcement (audit B-14 / S-M2; checklist S-7, S-8). Uses the immediate-suspension
 * primitive; whether FORRES suspends immediately or at day close is an open decision (Q10).
 */
import { randomUUID } from "node:crypto";
import { type Server as HttpServer, createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { sql } from "kysely";
import { type Socket, io as connect } from "socket.io-client";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../../src/app.js";
import type { TenantFixture } from "../../src/infrastructure/database/fixtures.js";
import { createRedis } from "../../src/infrastructure/redis/redis.js";
import {
  type RealtimeControl,
  createSocketServer,
} from "../../src/infrastructure/websocket/socket-server.js";
import {
  type GuestClient,
  type StaffClient,
  idem,
  joinAsGuest,
  loginStaff,
} from "../helpers/clients.js";
import { type Harness, ORIGIN, TEST_PASSWORD, createHarness } from "../helpers/harness.js";
import { storefront } from "../helpers/online.js";
import { type OperatorClient, setupOperator, signInOperator } from "../helpers/platform.js";

let h: Harness;
let A: TenantFixture;
let B: TenantFixture;
let ops: OperatorClient;
let cashier: StaffClient;
let guest: GuestClient;
let trackingToken: string;
let tenantName: string;
let http: HttpServer;
let rt: RealtimeControl;
let pub: ReturnType<typeof createRedis>;
let sub: ReturnType<typeof createRedis>;
let socket: Socket;

const asTenant = <T>(tenantId: string, q: (tx: typeof h.migratorDb) => Promise<T>) =>
  h.migratorDb.transaction().execute(async (tx) => {
    await sql`SELECT set_config('app.tenant_id', ${tenantId}, true)`.execute(tx);
    return q(tx);
  });

async function counts(tenantId: string) {
  return asTenant(tenantId, async (tx) => {
    const r = await sql<Record<string, string>>`
      SELECT (SELECT count(*) FROM app.table_sessions WHERE status <> 'closed') AS open_sessions,
             (SELECT count(*) FROM app.orders) AS orders,
             (SELECT count(*) FROM app.order_items) AS order_items,
             (SELECT count(*) FROM app.payments) AS payments,
             (SELECT count(*) FROM app.receipts) AS receipts,
             (SELECT count(*) FROM app.online_orders) AS online_orders`.execute(tx);
    return r.rows[0];
  });
}

beforeAll(async () => {
  h = await createHarness({ platform: true });
  [A, B] = await Promise.all([
    h.fixture({ planCode: "standard", online: true }),
    h.fixture({ planCode: "standard", online: true }),
  ]);
  ops = await signInOperator(h, await setupOperator(h, "operations_admin"));
  tenantName = (await ops.get(`/restaurants/${A.tenantId}`)).body.name;

  // Live service at A: a settled table, a seated table with a guest order, an online pickup order.
  cashier = await loginStaff(h.app, A.users.cashier.email, TEST_PASSWORD);
  const paid = (await cashier.post(`/tables/${A.tables[1]!.id}/sessions`, { guestCount: 1 })).body
    .session.id;
  await cashier.post(
    `/sessions/${paid}/orders`,
    { items: [{ menuItemId: A.menu[0]!.id, quantity: 1 }] },
    idem(),
  );
  const total = (await cashier.get(`/sessions/${paid}/bill`)).body.totalYen as number;
  await cashier.post(
    `/sessions/${paid}/checkout/cash`,
    { amountReceivedYen: total, expectedTotalYen: total },
    idem(),
  );
  guest = await joinAsGuest(h.app, A.tables[0]!.qrToken);
  expect((await guest.order([{ menuItemId: A.menu[1]!.id, quantity: 1 }])).status).toBe(201);
  const karaage = A.menu.find((m) => m.nameEn === "Karaage set meal")!;
  trackingToken = (
    await storefront(h.app, A.storeToken!).place("pickup", [
      { menuItemId: karaage.id, quantity: 2 },
    ])
  ).trackingToken;

  // A live staff socket.
  pub = createRedis(h.deps.config, "susp-pub");
  sub = createRedis(h.deps.config, "susp-sub");
  http = createServer(createApp(h.deps));
  rt = createSocketServer(http, h.deps, { pub, sub });
  h.deps.realtime = rt;
  await new Promise<void>((resolve) => http.listen(0, resolve));
  const waiter = await loginStaff(h.app, A.users.waiter.email, TEST_PASSWORD);
  socket = connect(`http://127.0.0.1:${(http.address() as AddressInfo).port}`, {
    path: "/socket.io",
    transports: ["websocket"],
    extraHeaders: { cookie: waiter.cookie, origin: ORIGIN },
    reconnection: false,
    forceNew: true,
  });
  await new Promise<void>((resolve, reject) => {
    socket.once("session.ready", () => resolve());
    socket.once("connect_error", reject);
  });
});

afterAll(async () => {
  socket.disconnect();
  await rt.io.close();
  await Promise.allSettled([pub.quit(), sub.quit()]);
  await h.close();
});

describe("suspension guards", () => {
  it("requires the exact restaurant name and a reason", async () => {
    const wrong = await ops.post(`/restaurants/${A.tenantId}/suspend`, {
      reason: "abuse report",
      confirmName: "nope",
    });
    expect(wrong.status).toBe(422);
    expect(wrong.body.error.code).toBe("confirmation_mismatch");
    const noReason = await ops.post(`/restaurants/${A.tenantId}/suspend`, {
      reason: "",
      confirmName: tenantName,
    });
    expect(noReason.status).toBe(400);
  });
});

describe("suspending restaurant A", () => {
  let before: Awaited<ReturnType<typeof counts>>;
  let disconnected: Promise<void>;

  beforeAll(async () => {
    before = await counts(A.tenantId);
    disconnected = new Promise((resolve) => socket.once("disconnect", () => resolve()));
    const res = await ops.post(`/restaurants/${A.tenantId}/suspend`, {
      reason: "Security incident: compromised account",
      confirmName: tenantName,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.revokedSessions).toBeGreaterThanOrEqual(2);
  });

  it("revokes existing staff sessions immediately", async () => {
    expect((await cashier.get("/floor/tables")).status).toBe(401);
  });

  it("disconnects live staff sockets", async () => {
    await expect(
      Promise.race([
        disconnected,
        new Promise((_, rej) => setTimeout(() => rej(new Error("still connected")), 3000)),
      ]),
    ).resolves.toBeUndefined();
  });

  it("refuses new staff logins with tenant_inactive", async () => {
    const res = await request(h.app)
      .post("/api/v1/auth/login")
      .set("Origin", ORIGIN)
      .send({ email: A.users.owner.email, password: TEST_PASSWORD });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe("tenant_inactive");
  });

  it("existing guest phones can no longer order; new QR joins are refused; the menu shows ordering off", async () => {
    expect((await guest.order([{ menuItemId: A.menu[1]!.id, quantity: 1 }])).status).toBe(401);
    const join = await request(h.app)
      .post(`/api/v1/public/tables/${A.tables[2]!.qrToken}/join`)
      .set("Origin", ORIGIN)
      .send({});
    expect(join.status).toBe(403);
    expect(join.body.error.code).toBe("tenant_inactive");
    const view = await request(h.app).get(`/api/v1/public/tables/${A.tables[2]!.qrToken}`);
    expect(view.status).toBe(200);
    expect(view.body.orderingEnabled).toBe(false);
  });

  it("the storefront is unavailable and refuses new online orders", async () => {
    const store = storefront(h.app, A.storeToken!);
    expect((await store.store()).body.state).toBe("unavailable");
    const karaage = A.menu.find((m) => m.nameEn === "Karaage set meal")!;
    const quote = await store.quote({
      fulfillmentType: "pickup",
      items: [{ menuItemId: karaage.id, quantity: 2 }],
    });
    expect(quote.status).toBe(403);
    expect(quote.body.error.code).toBe("tenant_inactive");
  });

  it("customers can still track an already placed online order", async () => {
    const res = await storefront(h.app, A.storeToken!).track(trackingToken);
    expect(res.status).toBe(200);
  });

  it("deletes or changes NOTHING: open tables, orders, payments, receipts and online orders are intact", async () => {
    expect(await counts(A.tenantId)).toEqual(before);
    expect(Number(before?.["open_sessions"])).toBeGreaterThanOrEqual(1);
    expect(Number(before?.["payments"])).toBe(1);
  });

  it("does not affect restaurant B", async () => {
    const bCashier = await loginStaff(h.app, B.users.cashier.email, TEST_PASSWORD);
    expect(
      (await bCashier.post(`/tables/${B.tables[0]!.id}/sessions`, { guestCount: 1 })).status,
    ).toBe(201);
    expect((await storefront(h.app, B.storeToken!).store()).body.state).not.toBe("unavailable");
  });

  it("is audited with reason and before/after status", async () => {
    const row = await h.migratorDb
      .selectFrom("platform_audit_events")
      .selectAll()
      .where("action", "=", "platform.restaurant.suspended")
      .where("tenant_id", "=", A.tenantId)
      .executeTakeFirstOrThrow();
    expect(row).toMatchObject({
      reason: "Security incident: compromised account",
      before: { status: "active" },
      after: { status: "suspended" },
    });
    const detail = (await ops.get(`/restaurants/${A.tenantId}`)).body;
    expect(detail).toMatchObject({
      status: "suspended",
      suspendedReason: "Security incident: compromised account",
    });
  });

  it("cannot be suspended twice; adding a branch to a suspended restaurant is refused", async () => {
    const again = await ops.post(`/restaurants/${A.tenantId}/suspend`, {
      reason: "again",
      confirmName: tenantName,
    });
    expect(again.status).toBe(409);
    const branch = await ops.post(
      `/restaurants/${A.tenantId}/branches`,
      { branch: { name: "x" }, subscription: { planCode: "basic" } },
      { "Idempotency-Key": randomUUID() },
    );
    expect(branch.status).toBe(409);
  });
});

describe("reactivation", () => {
  it("restores login, QR ordering and the storefront; data is as it was", async () => {
    const res = await ops.post(`/restaurants/${A.tenantId}/reactivate`, {
      reason: "Incident resolved",
    });
    expect(res.status).toBe(204);
    const owner = await loginStaff(h.app, A.users.owner.email, TEST_PASSWORD);
    expect((await owner.get("/floor/tables")).status).toBe(200);
    const g = await joinAsGuest(h.app, A.tables[2]!.qrToken);
    expect((await g.order([{ menuItemId: A.menu[0]!.id, quantity: 1 }])).status).toBe(201);
    expect((await storefront(h.app, A.storeToken!).store()).body.state).not.toBe("unavailable");
    // The table seated before the suspension is still open and can be settled normally.
    const floor = (await owner.get("/floor/tables")).body.tables as { id: string; state: string }[];
    expect(floor.find((t) => t.id === A.tables[0]!.id)?.state).toBe("occupied");
  });
});
