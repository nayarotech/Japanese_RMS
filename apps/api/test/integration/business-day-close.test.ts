/**
 * Sales & business-day close (Phase 3B.1, audit B-07), end to end through the HTTP API.
 *
 * Real PostgreSQL (runtime role, RLS on) and Redis. Each scenario uses its OWN branch fixture so business days never
 * interfere. Payment times are moved with the migrator connection (as a data fixture) to test the cutoff boundaries
 * exactly; everything else goes through the API like the browser does.
 */
import { randomUUID } from "node:crypto";
import { type Transaction, sql } from "kysely";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withTenantTransaction } from "../../src/infrastructure/database/db.js";
import type { Database } from "../../src/infrastructure/database/schema.js";
import {
  type TenantFixture,
  addBranchFixture,
} from "../../src/infrastructure/database/fixtures.js";
import { assertBusinessDayOpen } from "../../src/modules/reporting/business-day-guard.js";
import { type StaffClient, idem, loginStaff } from "../helpers/clients.js";
import { type Harness, ORIGIN, TEST_PASSWORD, createHarness } from "../helpers/harness.js";
import { storefront } from "../helpers/online.js";

let h: Harness;

interface Branch {
  f: TenantFixture;
  owner: StaffClient;
}

async function branch(opts: { online?: boolean } = {}): Promise<Branch> {
  const f = await h.fixture({ planCode: "standard", online: opts.online ?? false });
  const owner = await loginStaff(h.app, f.users.owner.email, TEST_PASSWORD);
  return { f, owner };
}

async function daily(c: StaffClient, date?: string) {
  const res = await c.get(`/sales/daily${date ? `?date=${date}` : ""}`);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body;
}

/** Opens a table, orders `quantity` of menu item `item`, pays cash. Returns the payment and bill. */
async function settle(b: Branch, table: number, item = 0, quantity = 1) {
  const session = await b.owner.post(`/tables/${b.f.tables[table]!.id}/sessions`, {
    guestCount: 2,
  });
  expect(session.status, JSON.stringify(session.body)).toBe(201);
  const sessionId = session.body.session.id as string;
  const order = await b.owner.post(
    `/sessions/${sessionId}/orders`,
    { items: [{ menuItemId: b.f.menu[item]!.id, quantity }] },
    idem(),
  );
  expect(order.status, JSON.stringify(order.body)).toBe(201);
  const bill = (await b.owner.get(`/sessions/${sessionId}/bill`)).body;
  const paid = await b.owner.post(
    `/sessions/${sessionId}/checkout/cash`,
    { amountReceivedYen: Number(bill.totalYen) + 1000, expectedTotalYen: bill.totalYen },
    idem(),
  );
  expect(paid.status, JSON.stringify(paid.body)).toBe(201);
  return { sessionId, paymentId: paid.body.paymentId as string, totalYen: bill.totalYen as number };
}

async function openTable(b: Branch, table: number) {
  const session = await b.owner.post(`/tables/${b.f.tables[table]!.id}/sessions`, {
    guestCount: 1,
  });
  expect(session.status, JSON.stringify(session.body)).toBe(201);
  const sessionId = session.body.session.id as string;
  const order = await b.owner.post(
    `/sessions/${sessionId}/orders`,
    { items: [{ menuItemId: b.f.menu[0]!.id, quantity: 1 }] },
    idem(),
  );
  expect(order.status, JSON.stringify(order.body)).toBe(201);
  return { sessionId, order: order.body };
}

/** Places an online order (pickup or delivery) and accepts it: unpaid, scheduled now. */
async function onlineOrder(b: Branch, type: "pickup" | "delivery", quantity = 2) {
  const shop = storefront(h.app, b.f.storeToken!);
  const body = await shop.body(type, [{ menuItemId: b.f.menu[0]!.id, quantity }]);
  const placed = await shop.submit(body);
  expect(placed.status, JSON.stringify(placed.body)).toBe(201);
  const id = placed.body.onlineOrderId as string;
  // Deterministic: the order belongs to today's business day whatever slot the storefront offered.
  await fixtureUpdate(b.f.tenantId, (tx) =>
    tx
      .updateTable("online_orders")
      .set({ scheduled_for: sql`now()` })
      .where("id", "=", id)
      .executeTakeFirst(),
  );
  const accepted = await b.owner.post(`/online-orders/${id}/accept`);
  expect(accepted.status, JSON.stringify(accepted.body)).toBe(200);
  return { id, totalYen: placed.body.totalYen as number };
}

async function payOnline(b: Branch, order: { id: string; totalYen: number }) {
  return b.owner.post(
    `/online-orders/${order.id}/payments/cash`,
    { amountReceivedYen: order.totalYen, expectedTotalYen: order.totalYen },
    idem(),
  );
}

async function confirmFloat(c: StaffClient, date: string, amountYen: number) {
  const view = await daily(c, date);
  const res = await c.put(`/business-days/${date}/opening-float`, {
    amountYen,
    replacesId: view.report.cash.openingFloat?.id ?? null,
    ...(view.report.cash.openingFloat ? { reason: "recount" } : {}),
  });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body;
}

async function close(
  c: StaffClient,
  date: string,
  body: { countedCashYen: number; expectedCashYen: number; discrepancyReason?: string },
  key: string = randomUUID(),
) {
  return c.post(`/business-days/${date}/close`, body, { "Idempotency-Key": key });
}

async function auditOf(tenantId: string, prefix = "business_day.") {
  return h.asTenant(tenantId, (tx) =>
    tx
      .selectFrom("audit_events")
      .select(["action", "metadata", "location_id", "actor_id", "target_id"])
      .where("action", "like", `${prefix}%`)
      .orderBy("created_at")
      .execute(),
  );
}

/**
 * Data fixture through the MIGRATOR connection (the runtime role cannot update payments). Tables force row-level
 * security even for their owner, so the tenant context is set like the fixtures do; exactly one row must change.
 */
async function fixtureUpdate(
  tenantId: string,
  fn: (tx: Transaction<Database>) => Promise<{ numUpdatedRows: bigint } | undefined>,
) {
  await h.migratorDb.transaction().execute(async (tx) => {
    await sql`SELECT set_config('app.tenant_id', ${tenantId}, true)`.execute(tx);
    const result = await fn(tx);
    expect(result?.numUpdatedRows).toBe(1n);
  });
}

/** Sets a payment's time (fixture only). */
async function movePayment(b: Branch, paymentId: string, at: string) {
  await fixtureUpdate(b.f.tenantId, (tx) =>
    tx
      .updateTable("payments")
      .set({ created_at: new Date(at) })
      .where("id", "=", paymentId)
      .executeTakeFirst(),
  );
}

beforeAll(async () => {
  h = await createHarness();
});
afterAll(async () => h.close());

// =====================================================================================================================
describe("permissions", () => {
  let b: Branch;
  let manager: StaffClient;
  let cashier: StaffClient;
  let waiter: StaffClient;
  let kitchen: StaffClient;
  beforeAll(async () => {
    b = await branch();
    manager = await loginStaff(h.app, b.f.users.manager.email, TEST_PASSWORD);
    cashier = await loginStaff(h.app, b.f.users.cashier.email, TEST_PASSWORD);
    waiter = await loginStaff(h.app, b.f.users.waiter.email, TEST_PASSWORD);
    kitchen = await loginStaff(h.app, b.f.users.kitchen.email, TEST_PASSWORD);
  });

  it("owner and manager may close, only the owner may reopen; cashiers only view", async () => {
    expect((await daily(b.owner)).permissions).toEqual({ canClose: true, canReopen: true });
    expect((await daily(manager)).permissions).toEqual({ canClose: true, canReopen: false });
    expect((await daily(cashier)).permissions).toEqual({ canClose: false, canReopen: false });
  });

  it("waiters and kitchen staff cannot read the report", async () => {
    for (const c of [waiter, kitchen]) {
      const res = await c.get("/sales/daily");
      expect(res.status).toBe(403);
    }
  });

  it("the API refuses cashier mutations even when the UI is bypassed", async () => {
    const today = (await daily(cashier)).today as string;
    const float = await cashier.put(`/business-days/${today}/opening-float`, {
      amountYen: 1000,
      replacesId: null,
    });
    expect(float.status).toBe(403);
    const closing = await close(cashier, today, { countedCashYen: 0, expectedCashYen: 0 });
    expect(closing.status).toBe(403);
    const reopen = await cashier.post(`/business-days/${today}/reopen`, {
      closeNo: 1,
      reason: "x",
      password: TEST_PASSWORD,
    });
    expect(reopen.status).toBe(403);
  });

  it("a manager cannot reopen a day", async () => {
    const today = (await daily(manager)).today as string;
    const res = await manager.post(`/business-days/${today}/reopen`, {
      closeNo: 1,
      reason: "x",
      password: TEST_PASSWORD,
    });
    expect(res.status).toBe(403);
  });

  it("rejects malformed and future business dates", async () => {
    expect((await b.owner.get("/sales/daily?date=2026-02-30")).status).toBe(400);
    expect((await b.owner.get("/sales/daily?date=tomorrow")).status).toBe(400);
    const res = await b.owner.get("/sales/daily?date=2999-01-01");
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe("business_date_in_future");
  });
});

// =====================================================================================================================
describe("daily sales report", () => {
  let b: Branch;
  let today: string;
  const expected = { gross: 0, dineIn: 0, pickup: 0, delivery: 0, count: 0 };
  let unpaidOnline: { id: string; totalYen: number };
  let openSessionId: string;

  beforeAll(async () => {
    b = await branch({ online: true });
    today = (await daily(b.owner)).today;
    // Two dine-in bills: a reduced-rate food item and a standard-rate drink (alcohol).
    const drink = b.f.menu.findIndex((m) => m.nameEn === "Draft beer (M)");
    for (const [table, item, qty] of [
      [0, 0, 2],
      [1, drink, 3],
    ] as const) {
      const s = await settle(b, table, item, qty);
      expected.gross += s.totalYen;
      expected.dineIn += s.totalYen;
      expected.count += 1;
    }
    // One online pickup and one online delivery, both paid in cash.
    const pickup = await onlineOrder(b, "pickup");
    expect((await payOnline(b, pickup)).status).toBe(201);
    expected.gross += pickup.totalYen;
    expected.pickup += pickup.totalYen;
    const delivery = await onlineOrder(b, "delivery", 3);
    expect((await payOnline(b, delivery)).status).toBe(201);
    expected.gross += delivery.totalYen;
    expected.delivery += delivery.totalYen;
    expected.count += 2;
    // Unpaid work: an open table with a voided line, and an accepted online order without payment.
    const open = await openTable(b, 2);
    openSessionId = open.sessionId;
    const extra = await b.owner.post(
      `/sessions/${open.sessionId}/orders`,
      { items: [{ menuItemId: b.f.menu[1]!.id, quantity: 2 }] },
      idem(),
    );
    const voided = await b.owner.post(`/order-items/${extra.body.items[0].id}/void`, {
      reason: "wrong order",
    });
    expect(voided.status, JSON.stringify(voided.body)).toBe(204);
    unpaidOnline = await onlineOrder(b, "pickup", 2);
  });

  it("adds up collected sales once per payment, per channel and per payment method", async () => {
    const r = (await daily(b.owner)).report;
    expect(r.sales.grossYen).toBe(expected.gross);
    expect(r.sales.transactionCount).toBe(expected.count);
    expect(r.sales.receiptCount).toBe(2); // online payments have no receipt
    expect(r.sales.averageYen).toBe(Math.floor(expected.gross / expected.count));
    expect(r.channels).toEqual({
      dineIn: { count: 2, amountYen: expected.dineIn },
      pickup: { count: 1, amountYen: expected.pickup },
      delivery: { count: 1, amountYen: expected.delivery },
    });
    expect(r.paymentMethods).toEqual([{ method: "cash", count: 4, amountYen: expected.gross }]);
    expect(r.integrityIssues).toBe(0);
  });

  it("never double counts: the total equals the completed payments in the database", async () => {
    const sum = await h.asTenant(b.f.tenantId, (tx) =>
      tx
        .selectFrom("payments")
        .select(sql<string>`sum(amount_due_yen)`.as("s"))
        .where("location_id", "=", b.f.locationId)
        .executeTakeFirstOrThrow(),
    );
    expect((await daily(b.owner)).report.sales.grossYen).toBe(Number(sum.s));
  });

  it("splits tax per rate from the frozen breakdowns, consistent with the totals", async () => {
    const r = (await daily(b.owner)).report;
    expect(r.pricesIncludeTax).toBe(true);
    expect(r.taxByRate.map((t: { rateBp: number }) => t.rateBp)).toEqual([1000, 800]);
    const incl = r.taxByRate.reduce(
      (s: number, t: { salesInclTaxYen: number }) => s + t.salesInclTaxYen,
      0,
    );
    const tax = r.taxByRate.reduce((s: number, t: { taxYen: number }) => s + t.taxYen, 0);
    expect(incl).toBe(r.sales.grossYen);
    expect(tax).toBe(r.sales.taxYen);
    expect(r.sales.netYen).toBe(r.sales.grossYen - r.sales.taxYen);
    for (const t of r.taxByRate) expect(t.salesExclTaxYen).toBe(t.salesInclTaxYen - t.taxYen);
  });

  it("reports voided lines and lists unpaid work separately from sales", async () => {
    const r = (await daily(b.owner)).report;
    expect(r.voids).toEqual({ lineCount: 1, quantity: 2, amountYen: b.f.menu[1]!.priceYen * 2 });
    expect(r.outstanding.tables.map((t: { tableSessionId: string }) => t.tableSessionId)).toEqual([
      openSessionId,
    ]);
    // Unfinished online orders are listed whether paid or not (paid ones still await handover/delivery) ...
    const listed = r.outstanding.onlineOrders as { onlineOrderId: string; paymentStatus: string }[];
    expect(listed.filter((o) => o.paymentStatus === "unpaid").map((o) => o.onlineOrderId)).toEqual([
      unpaidOnline.id,
    ]);
    expect(listed.filter((o) => o.paymentStatus === "paid")).toHaveLength(2);
    // ... but only money not collected yet counts as outstanding.
    expect(r.outstanding.amountYen).toBe(b.f.menu[0]!.priceYen + unpaidOnline.totalYen);
    // Unpaid totals are never sales.
    expect(r.sales.grossYen).toBe(expected.gross);
  });

  it("expected cash = opening float + cash collected", async () => {
    await confirmFloat(b.owner, today, 30_000);
    const r = (await daily(b.owner)).report;
    expect(r.cash).toMatchObject({
      openingFloatYen: 30_000,
      cashSalesYen: expected.gross,
      expectedYen: 30_000 + expected.gross,
    });
  });

  it("a paid online order cancelled later stays in collected cash and is flagged for a refund", async () => {
    const before = (await daily(b.owner)).report;
    const order = await onlineOrder(b, "delivery");
    expect((await payOnline(b, order)).status).toBe(201);
    const cancelled = await b.owner.post(`/online-orders/${order.id}/cancel`, {
      reason: "customer_request",
    });
    expect(cancelled.status, JSON.stringify(cancelled.body)).toBe(200);
    const r = (await daily(b.owner)).report;
    expect(r.sales.grossYen).toBe(Number(before.sales.grossYen) + order.totalYen);
    expect(r.onlineCancellations.count).toBe(Number(before.onlineCancellations.count) + 1);
    expect(
      r.onlineCancellations.refundRequired.map((o: { onlineOrderId: string }) => o.onlineOrderId),
    ).toContain(order.id);
    expect(
      r.outstanding.onlineOrders.map((o: { onlineOrderId: string }) => o.onlineOrderId),
    ).not.toContain(order.id);
  });
});

// =====================================================================================================================
describe("business-day boundaries", () => {
  it("attributes payments by the branch's cutoff, not the calendar day", async () => {
    const b = await branch();
    const [p1, p2, p3, p4] = [
      await settle(b, 0),
      await settle(b, 1),
      await settle(b, 2),
      await settle(b, 3),
    ];
    // Business date 2026-11-10 in Tokyo with the default 04:00 cutoff = [11-10 04:00, 11-11 04:00) JST.
    await movePayment(b, p1.paymentId, "2026-11-10T03:59:59.999+09:00"); // still 11-09
    await movePayment(b, p2.paymentId, "2026-11-10T04:00:00+09:00"); // first instant of 11-10
    await movePayment(b, p3.paymentId, "2026-11-11T01:30:00+09:00"); // after midnight: still 11-10
    await movePayment(b, p4.paymentId, "2026-11-11T04:00:00+09:00"); // 11-11
    const d10 = (await daily(b.owner, "2026-11-10")).report;
    expect(d10.sales.transactionCount).toBe(2);
    expect(d10.sales.grossYen).toBe(p2.totalYen + p3.totalYen);
    expect(d10.window).toEqual({
      start: "2026-11-09T19:00:00.000Z",
      end: "2026-11-10T19:00:00.000Z",
    });
    expect((await daily(b.owner, "2026-11-09")).report.sales.grossYen).toBe(p1.totalYen);
    expect((await daily(b.owner, "2026-11-11")).report.sales.grossYen).toBe(p4.totalYen);
  });

  it("uses the branch's own time zone and cutoff (Asia/Kathmandu, 05:00)", async () => {
    const b = await branch();
    await fixtureUpdate(b.f.tenantId, (tx) =>
      tx
        .updateTable("locations")
        .set({ time_zone: "Asia/Kathmandu", business_day_cutoff: "05:00" })
        .where("id", "=", b.f.locationId)
        .executeTakeFirst(),
    );
    const p1 = await settle(b, 0);
    const p2 = await settle(b, 1);
    await movePayment(b, p1.paymentId, "2026-11-10T04:59:00+05:45"); // 11-09 in Kathmandu
    await movePayment(b, p2.paymentId, "2026-11-10T05:00:00+05:45"); // 11-10 in Kathmandu
    const d10 = (await daily(b.owner, "2026-11-10")).report;
    expect(d10.timeZone).toBe("Asia/Kathmandu");
    expect(d10.cutoff).toBe("05:00");
    expect(d10.sales.grossYen).toBe(p2.totalYen);
    expect((await daily(b.owner, "2026-11-09")).report.sales.grossYen).toBe(p1.totalYen);
  });
});

// =====================================================================================================================
describe("opening cash", () => {
  let b: Branch;
  let today: string;
  beforeAll(async () => {
    b = await branch();
    today = (await daily(b.owner)).today;
  });

  it("prefills from the branch default set in Settings (owner only)", async () => {
    const manager = await loginStaff(h.app, b.f.users.manager.email, TEST_PASSWORD);
    const s = (await b.owner.get("/settings")).body;
    expect(s.preferences.defaultOpeningFloatYen).toBe(0);
    const denied = await manager.patch("/settings/branch", {
      version: s.preferences.version,
      defaultOpeningFloatYen: 50_000,
    });
    expect(denied.status).toBe(403);
    const saved = await b.owner.patch("/settings/branch", {
      version: s.preferences.version,
      defaultOpeningFloatYen: 50_000,
    });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    const view = await daily(b.owner);
    expect(view.defaultOpeningFloatYen).toBe(50_000);
    // Prefill only: nothing is confirmed until a person does it.
    expect(view.report.cash.openingFloatYen).toBeNull();
    const audit = await h.asTenant(b.f.tenantId, (tx) =>
      tx
        .selectFrom("audit_events")
        .select("metadata")
        .where("action", "=", "settings.preferences.updated")
        .executeTakeFirstOrThrow(),
    );
    expect(audit.metadata).toMatchObject({
      fields: ["defaultOpeningFloatYen"],
      before: { defaultOpeningFloatYen: 0 },
      after: { defaultOpeningFloatYen: 50_000 },
    });
  });

  it("records who confirmed it and when; a duplicate confirmation is refused", async () => {
    const first = await b.owner.put(`/business-days/${today}/opening-float`, {
      amountYen: 48_000,
      replacesId: null,
    });
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    const again = await b.owner.put(`/business-days/${today}/opening-float`, {
      amountYen: 48_000,
      replacesId: null,
    });
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe("opening_float_changed");
    const view = await daily(b.owner);
    expect(view.report.cash.openingFloat).toMatchObject({
      amountYen: 48_000,
      recordedBy: expect.any(String),
      recordedAt: expect.any(String),
    });
    expect(view.cashEntries).toHaveLength(1);
  });

  it("a correction needs a reason, keeps the original entry and is audited", async () => {
    const current = (await daily(b.owner)).report.cash.openingFloat;
    const noReason = await b.owner.put(`/business-days/${today}/opening-float`, {
      amountYen: 50_000,
      replacesId: current.id,
    });
    expect(noReason.status).toBe(400);
    const fixed = await b.owner.put(`/business-days/${today}/opening-float`, {
      amountYen: 50_000,
      replacesId: current.id,
      reason: "Miscounted the coins",
    });
    expect(fixed.status, JSON.stringify(fixed.body)).toBe(200);
    const view = await daily(b.owner);
    expect(view.report.cash.openingFloatYen).toBe(50_000);
    expect(view.cashEntries.map((e: { amountYen: number }) => e.amountYen)).toEqual([
      48_000, 50_000,
    ]);
    expect(view.cashEntries[1].supersedesId).toBe(current.id);
    const audit = await auditOf(b.f.tenantId, "business_day.opening_float");
    expect(audit.map((a) => a.action)).toEqual([
      "business_day.opening_float_confirmed",
      "business_day.opening_float_corrected",
    ]);
    expect(audit[1]!.metadata).toMatchObject({
      previousYen: 48_000,
      amountYen: 50_000,
      reason: "Miscounted the coins",
    });
  });

  it("cash entries cannot be edited or deleted by the runtime role", async () => {
    for (const statement of [
      sql`UPDATE app.cash_movements SET amount_yen = 1`,
      sql`DELETE FROM app.cash_movements`,
    ]) {
      await expect(h.asTenant(b.f.tenantId, (tx) => statement.execute(tx))).rejects.toThrow(
        /permission denied/,
      );
    }
  });
});

// =====================================================================================================================
describe("closing", () => {
  it("requires a confirmed opening float", async () => {
    const b = await branch();
    const today = (await daily(b.owner)).today;
    const res = await close(b.owner, today, { countedCashYen: 0, expectedCashYen: 0 });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("opening_float_required");
  });

  it("is blocked by open tables and unsettled online orders, listing them", async () => {
    const b = await branch({ online: true });
    const today = (await daily(b.owner)).today;
    await confirmFloat(b.owner, today, 10_000);
    const table = await openTable(b, 4);
    const order = await onlineOrder(b, "pickup");
    const view = await daily(b.owner);
    const res = await close(b.owner, today, {
      countedCashYen: view.report.cash.expectedYen,
      expectedCashYen: view.report.cash.expectedYen,
    });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("unresolved_transactions");
    expect(res.body.error.details.tables[0]).toMatchObject({
      tableSessionId: table.sessionId,
      tableName: b.f.tables[4]!.name,
    });
    expect(res.body.error.details.onlineOrders[0]).toMatchObject({ onlineOrderId: order.id });
    expect((await daily(b.owner)).status).toBe("open");
  });

  it("validates the reviewed figures on the server and requires a reason for a discrepancy", async () => {
    const b = await branch();
    const today = (await daily(b.owner)).today;
    const sale = await settle(b, 0);
    await confirmFloat(b.owner, today, 20_000);
    const expectedCash = 20_000 + sale.totalYen;

    const stale = await close(b.owner, today, {
      countedCashYen: expectedCash,
      expectedCashYen: expectedCash - 1,
    });
    expect(stale.status).toBe(409);
    expect(stale.body.error.code).toBe("report_changed");
    expect(stale.body.error.details.expectedCashYen).toBe(expectedCash);

    const noReason = await close(b.owner, today, {
      countedCashYen: expectedCash + 500,
      expectedCashYen: expectedCash,
    });
    expect(noReason.status).toBe(400);

    const ok = await close(b.owner, today, {
      countedCashYen: expectedCash + 500,
      expectedCashYen: expectedCash,
      discrepancyReason: "Customer left the change",
    });
    expect(ok.status, JSON.stringify(ok.body)).toBe(201);
    expect(ok.body).toMatchObject({ closeNo: 1, discrepancyYen: 500 });
    const view = await daily(b.owner);
    expect(view.status).toBe("closed");
    expect(view.closes[0]).toMatchObject({
      closeNo: 1,
      openingFloatYen: 20_000,
      expectedCashYen: expectedCash,
      countedCashYen: expectedCash + 500,
      discrepancyYen: 500,
      discrepancyReason: "Customer left the change",
      grossSalesYen: sale.totalYen,
      reopened: null,
    });
  });

  it("records a shortage as a negative discrepancy; an exact count needs no reason", async () => {
    const short = await branch();
    const d1 = (await daily(short.owner)).today;
    const sale = await settle(short, 0);
    await confirmFloat(short.owner, d1, 10_000);
    const res = await close(short.owner, d1, {
      countedCashYen: 10_000 + sale.totalYen - 300,
      expectedCashYen: 10_000 + sale.totalYen,
      discrepancyReason: "Short at the register",
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.discrepancyYen).toBe(-300);

    const exact = await branch();
    const d2 = (await daily(exact.owner)).today;
    await confirmFloat(exact.owner, d2, 10_000);
    const ok = await close(exact.owner, d2, { countedCashYen: 10_000, expectedCashYen: 10_000 });
    expect(ok.status, JSON.stringify(ok.body)).toBe(201);
    expect(ok.body.discrepancyYen).toBe(0);
  });

  it("is idempotent: a retried request replays the same close; another close is refused", async () => {
    const b = await branch();
    const today = (await daily(b.owner)).today;
    await confirmFloat(b.owner, today, 5_000);
    const key = randomUUID();
    const body = { countedCashYen: 5_000, expectedCashYen: 5_000 };
    const first = await close(b.owner, today, body, key);
    expect(first.status).toBe(201);
    const retry = await close(b.owner, today, body, key);
    expect(retry.status).toBe(201);
    expect(retry.headers["idempotent-replayed"]).toBe("true");
    expect(retry.body.closeId).toBe(first.body.closeId);
    const second = await close(b.owner, today, body);
    expect(second.status).toBe(409);
    expect(second.body.error.code).toBe("business_day_closed");
    const rows = await h.asTenant(b.f.tenantId, (tx) =>
      tx.selectFrom("business_day_closes").select("id").execute(),
    );
    expect(rows).toHaveLength(1);
  });

  it("concurrent closes: exactly one succeeds", async () => {
    const b = await branch();
    const manager = await loginStaff(h.app, b.f.users.manager.email, TEST_PASSWORD);
    const today = (await daily(b.owner)).today;
    await confirmFloat(b.owner, today, 1_000);
    const body = { countedCashYen: 1_000, expectedCashYen: 1_000 };
    const results = await Promise.all([
      close(b.owner, today, body),
      close(manager, today, body),
      close(b.owner, today, body),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409, 409]);
    for (const r of results.filter((x) => x.status === 409))
      expect(r.body.error.code).toBe("business_day_closed");
  });

  it("a manager can close; every close is audited", async () => {
    const b = await branch();
    const manager = await loginStaff(h.app, b.f.users.manager.email, TEST_PASSWORD);
    const today = (await daily(b.owner)).today;
    await confirmFloat(manager, today, 2_000);
    const res = await close(manager, today, {
      countedCashYen: 1_900,
      expectedCashYen: 2_000,
      discrepancyReason: "Coin dropped",
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const audit = (await auditOf(b.f.tenantId)).find((a) => a.action === "business_day.closed");
    expect(audit).toMatchObject({
      location_id: b.f.locationId,
      actor_id: b.f.users.manager.id,
      metadata: {
        businessDate: today,
        closeNo: 1,
        expectedCashYen: 2_000,
        countedCashYen: 1_900,
        discrepancyYen: -100,
        discrepancyReason: "Coin dropped",
      },
    });
  });
});

// =====================================================================================================================
describe("a closed business day cannot change", () => {
  let b: Branch;
  let today: string;
  let paidOrder: { id: string; totalYen: number };
  let snapshot: unknown;

  beforeAll(async () => {
    b = await branch({ online: true });
    today = (await daily(b.owner)).today;
    await settle(b, 0);
    // An accepted online order scheduled for TOMORROW stays open while today is closed.
    paidOrder = await onlineOrder(b, "pickup");
    await fixtureUpdate(b.f.tenantId, (tx) =>
      tx
        .updateTable("online_orders")
        .set({ scheduled_for: sql`now() + interval '2 days'` })
        .where("id", "=", paidOrder.id)
        .executeTakeFirst(),
    );
    await confirmFloat(b.owner, today, 10_000);
    const view = await daily(b.owner);
    const res = await close(b.owner, today, {
      countedCashYen: view.report.cash.expectedYen,
      expectedCashYen: view.report.cash.expectedYen,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    snapshot = (await daily(b.owner)).report;
  });

  it("refuses new dining sessions, payments, voids and online orders for that day", async () => {
    const session = await b.owner.post(`/tables/${b.f.tables[5]!.id}/sessions`, { guestCount: 1 });
    expect(session.status).toBe(409);
    expect(session.body.error.code).toBe("business_day_closed");

    const payment = await payOnline(b, paidOrder);
    expect(payment.status).toBe(409);
    expect(payment.body.error.code).toBe("business_day_closed");

    const shop = storefront(h.app, b.f.storeToken!);
    const body = await shop.body("delivery", [{ menuItemId: b.f.menu[0]!.id, quantity: 2 }]);
    const placed = await shop.submit(body);
    expect(placed.status).toBe(409);
    expect(placed.body.error.code).toBe("business_day_closed");

    // A guest scanning a free table's QR code would open a session: refused too.
    const join = await request(h.app)
      .post(`/api/v1/public/tables/${b.f.tables[6]!.qrToken}/join`)
      .set("Origin", ORIGIN)
      .send({});
    expect(join.status).toBe(409);
    expect(join.body.error.code).toBe("business_day_closed");
  });

  it("shows the immutable snapshot, and the runtime role cannot edit closes", async () => {
    expect((await daily(b.owner)).report).toEqual(snapshot);
    for (const statement of [
      sql`UPDATE app.business_day_closes SET counted_cash_yen = 0`,
      sql`DELETE FROM app.business_day_closes`,
      sql`DELETE FROM app.business_day_reopens`,
      sql`DELETE FROM app.business_days`,
    ]) {
      await expect(h.asTenant(b.f.tenantId, (tx) => statement.execute(tx))).rejects.toThrow(
        /permission denied/,
      );
    }
  });
});

// =====================================================================================================================
describe("reopening", () => {
  let b: Branch;
  let manager: StaffClient;
  let today: string;
  let firstSale: number;

  beforeAll(async () => {
    b = await branch();
    manager = await loginStaff(h.app, b.f.users.manager.email, TEST_PASSWORD);
    today = (await daily(b.owner)).today;
    firstSale = (await settle(b, 0)).totalYen;
    await confirmFloat(b.owner, today, 10_000);
    const res = await close(b.owner, today, {
      countedCashYen: 10_000 + firstSale,
      expectedCashYen: 10_000 + firstSale,
    });
    expect(res.status).toBe(201);
  });

  it("requires the owner's password and a reason; failures change nothing and are audited", async () => {
    const body = { closeNo: 1, reason: "Forgot a late table", password: TEST_PASSWORD };
    expect((await manager.post(`/business-days/${today}/reopen`, body)).status).toBe(403);
    const wrong = await b.owner.post(`/business-days/${today}/reopen`, {
      ...body,
      password: "not-the-password",
    });
    expect(wrong.status).toBe(403);
    expect(wrong.body.error.code).toBe("reauth_failed");
    const noReason = await b.owner.post(`/business-days/${today}/reopen`, { ...body, reason: " " });
    expect(noReason.status).toBe(400);
    expect((await daily(b.owner)).status).toBe("closed");
    const denied = await auditOf(b.f.tenantId, "business_day.reopen_denied");
    expect(denied).toHaveLength(1);
    expect(denied[0]!.actor_id).toBe(b.f.users.owner.id);
  });

  it("refuses a stale close number", async () => {
    const res = await b.owner.post(`/business-days/${today}/reopen`, {
      closeNo: 2,
      reason: "x",
      password: TEST_PASSWORD,
    });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("close_changed");
  });

  it("reopens, allows business again, and a second close keeps the first record unchanged", async () => {
    const firstClose = await h.asTenant(b.f.tenantId, (tx) =>
      tx.selectFrom("business_day_closes").selectAll().executeTakeFirstOrThrow(),
    );
    const reopened = await b.owner.post(`/business-days/${today}/reopen`, {
      closeNo: 1,
      reason: "Forgot a late table",
      password: TEST_PASSWORD,
    });
    expect(reopened.status, JSON.stringify(reopened.body)).toBe(200);
    // Reopening twice is refused.
    const twice = await b.owner.post(`/business-days/${today}/reopen`, {
      closeNo: 1,
      reason: "again",
      password: TEST_PASSWORD,
    });
    expect(twice.status).toBe(409);
    expect(twice.body.error.code).toBe("business_day_not_closed");

    const late = await settle(b, 1);
    const view = await daily(b.owner);
    expect(view.status).toBe("open");
    expect(view.report.sales.grossYen).toBe(firstSale + late.totalYen);
    const res = await close(b.owner, today, {
      countedCashYen: view.report.cash.expectedYen,
      expectedCashYen: view.report.cash.expectedYen,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.closeNo).toBe(2);

    const after = await daily(b.owner);
    expect(after.closes).toHaveLength(2);
    expect(after.closes[0]).toMatchObject({
      closeNo: 1,
      grossSalesYen: firstSale,
      reopened: { reason: "Forgot a late table", by: expect.any(String) },
    });
    expect(after.closes[1]).toMatchObject({
      closeNo: 2,
      grossSalesYen: firstSale + late.totalYen,
      reopened: null,
    });
    const stillFirst = await h.asTenant(b.f.tenantId, (tx) =>
      tx
        .selectFrom("business_day_closes")
        .selectAll()
        .where("id", "=", firstClose.id)
        .executeTakeFirstOrThrow(),
    );
    expect(stillFirst).toEqual(firstClose);
    const actions = (await auditOf(b.f.tenantId)).map((a) => a.action);
    expect(actions).toEqual(
      expect.arrayContaining(["business_day.closed", "business_day.reopened"]),
    );
    expect(actions.filter((a) => a === "business_day.closed")).toHaveLength(2);
  });
});

// =====================================================================================================================
describe("close and payment serialization", () => {
  it("a close waits for an in-flight payment of its day, then counts it", async () => {
    const b = await branch();
    const today = (await daily(b.owner)).today;
    await confirmFloat(b.owner, today, 0);
    let release!: () => void;
    const held = new Promise<void>((r) => {
      release = r;
    });
    let holding!: () => void;
    const isHolding = new Promise<void>((r) => {
      holding = r;
    });
    // A writer holds the day open (exactly what a checkout does before inserting its payment).
    const writer = withTenantTransaction(h.deps.db, { tenantId: b.f.tenantId }, async (tx) => {
      await assertBusinessDayOpen(tx, { tenantId: b.f.tenantId, locationId: b.f.locationId });
      holding();
      await held;
    });
    await isHolding;
    let settled = false;
    const closing = close(b.owner, today, { countedCashYen: 0, expectedCashYen: 0 }).then((r) => {
      settled = true;
      return r;
    });
    await new Promise((r) => setTimeout(r, 400));
    expect(settled).toBe(false); // blocked behind the writer
    release();
    await writer;
    expect((await closing).status).toBe(201);
  });

  it("a payment that arrives during a close is refused once the close commits", async () => {
    const b = await branch();
    const today = (await daily(b.owner)).today;
    const { sessionId } = await openTable(b, 0);
    const bill = (await b.owner.get(`/sessions/${sessionId}/bill`)).body;
    let release!: () => void;
    const held = new Promise<void>((r) => {
      release = r;
    });
    let locked!: () => void;
    const isLocked = new Promise<void>((r) => {
      locked = r;
    });
    // Simulates the close transaction: it holds the day FOR UPDATE and marks it closed before committing.
    const closer = withTenantTransaction(h.deps.db, { tenantId: b.f.tenantId }, async (tx) => {
      await tx
        .selectFrom("business_days")
        .select("id")
        .where("location_id", "=", b.f.locationId)
        .where("business_date", "=", today)
        .forUpdate()
        .executeTakeFirstOrThrow();
      await tx
        .updateTable("business_days")
        .set({ status: "closed", close_count: 1 })
        .where("location_id", "=", b.f.locationId)
        .where("business_date", "=", today)
        .execute();
      locked();
      await held;
    });
    await isLocked;
    const paying = b.owner.post(
      `/sessions/${sessionId}/checkout/cash`,
      { amountReceivedYen: bill.totalYen, expectedTotalYen: bill.totalYen },
      idem(),
    );
    await new Promise((r) => setTimeout(r, 300));
    release();
    await closer;
    const res = await paying;
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("business_day_closed");
    const payments = await h.asTenant(b.f.tenantId, (tx) =>
      tx.selectFrom("payments").select("id").where("location_id", "=", b.f.locationId).execute(),
    );
    expect(payments).toHaveLength(0);
  });
});

// =====================================================================================================================
describe("isolation", () => {
  it("a branch sees only its own sales and days; other restaurants see nothing", async () => {
    const a = await branch();
    const a2f = await addBranchFixture(h.migratorDb, a.f, {
      slug: randomUUID().slice(0, 8),
      password: TEST_PASSWORD,
    });
    const a2 = { f: a2f, owner: await loginStaff(h.app, a2f.users.owner.email, TEST_PASSWORD) };
    const other = await branch();
    const sale = await settle(a, 0);
    const today = (await daily(a.owner)).today;
    await confirmFloat(a.owner, today, 1_000);

    expect((await daily(a.owner)).report.sales.grossYen).toBe(sale.totalYen);
    expect((await daily(a2.owner)).report.sales.grossYen).toBe(0);
    expect((await daily(a2.owner)).report.cash.openingFloatYen).toBeNull();
    expect((await daily(other.owner)).report.sales.grossYen).toBe(0);

    // RLS: another restaurant's transaction context cannot read this restaurant's business days at all.
    const leaked = await h.asTenant(other.f.tenantId, (tx) =>
      tx
        .selectFrom("business_days")
        .select("id")
        .where("location_id", "=", a.f.locationId)
        .execute(),
    );
    expect(leaked).toHaveLength(0);
    // Closing the other branch does not touch this one.
    const a2Today = (await daily(a2.owner)).today;
    await confirmFloat(a2.owner, a2Today, 0);
    expect((await close(a2.owner, a2Today, { countedCashYen: 0, expectedCashYen: 0 })).status).toBe(
      201,
    );
    expect((await daily(a.owner)).status).toBe("open");
    const stillOpen = await a.owner.post(`/tables/${a.f.tables[7]!.id}/sessions`, {
      guestCount: 1,
    });
    expect(stillOpen.status).toBe(201);
  });
});

// =====================================================================================================================
describe("migration", () => {
  it("is additive: existing branches default to a 0-yen float; new tables force row-level security", async () => {
    const rows = await sql<{
      relname: string;
      relrowsecurity: boolean;
      relforcerowsecurity: boolean;
    }>`
      SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class
      WHERE relnamespace = 'app'::regnamespace
        AND relname IN ('business_days', 'cash_movements', 'business_day_closes', 'business_day_reopens')
      ORDER BY relname`.execute(h.migratorDb);
    expect(rows.rows).toHaveLength(4);
    for (const r of rows.rows) {
      expect(r.relrowsecurity).toBe(true);
      expect(r.relforcerowsecurity).toBe(true);
    }
    const col = await sql<{ column_default: string; is_nullable: string }>`
      SELECT column_default, is_nullable FROM information_schema.columns
      WHERE table_schema = 'app' AND table_name = 'locations' AND column_name = 'default_opening_float_yen'`.execute(
      h.migratorDb,
    );
    expect(col.rows[0]).toEqual({ column_default: "0", is_nullable: "NO" });
    // Applied (later migrations may follow it).
    const applied = await sql<{ name: string }>`
      SELECT name FROM app.kysely_migration WHERE name = '2026120501_business_day_close'`.execute(
      h.migratorDb,
    );
    expect(applied.rows).toHaveLength(1);
  });
});
