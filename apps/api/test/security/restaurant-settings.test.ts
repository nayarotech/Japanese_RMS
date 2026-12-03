/**
 * Restaurant settings (Phase 3A, audit B-06): owners configure restaurant and branch information, opening hours,
 * special days, tax rates, receipt display and the QR-ordering preference through the API, safely.
 *
 * Fixture:
 *   Restaurant 1 = branch A (standard plan, five staff roles) + branch A2 (its own staff).
 *     A's owner is ALSO an owner at A2 (restaurant-wide authority); A2's own owner owns A2 only.
 *   Restaurant 2 = R2 (separate tenant). Restaurant 3 = R3 with a SUSPENDED subscription (no features).
 * Real PostgreSQL (runtime role, RLS on) and Redis.
 */
import { randomUUID } from "node:crypto";
import { sql } from "kysely";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  type TenantFixture,
  addBranchFixture,
} from "../../src/infrastructure/database/fixtures.js";
import { type StaffClient, idem, loginStaff } from "../helpers/clients.js";
import { type Harness, ORIGIN, TEST_PASSWORD, createHarness } from "../helpers/harness.js";

let h: Harness;
let A: TenantFixture;
let A2: TenantFixture;
let R2: TenantFixture;
let R3: TenantFixture;
let owner: StaffClient; // A's owner at A (owner of every branch)
let ownerAtA2: StaffClient; // the same person, signed in at A2
let a2Owner: StaffClient; // A2's own owner (A2 only)
let manager: StaffClient;
let cashier: StaffClient;
let r2Owner: StaffClient;

const settings = async (c: StaffClient) => {
  const res = await c.get("/settings");
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body;
};

async function auditOf(tenantId: string, prefix = "settings.") {
  return h.asTenant(tenantId, (tx) =>
    tx
      .selectFrom("audit_events")
      .select(["action", "metadata", "location_id", "actor_id"])
      .where("action", "like", `${prefix}%`)
      .orderBy("created_at")
      .execute(),
  );
}

/** Opens a table, orders one item from the POS, pays cash: returns the receipt id. */
async function settleOneItem(c: StaffClient, f: TenantFixture, tableIndex: number) {
  const session = await c.post(`/tables/${f.tables[tableIndex]!.id}/sessions`, { guestCount: 1 });
  expect(session.status, JSON.stringify(session.body)).toBe(201);
  const sessionId = session.body.session.id as string;
  const order = await c.post(
    `/sessions/${sessionId}/orders`,
    { items: [{ menuItemId: f.menu[0]!.id, quantity: 2 }] },
    idem(),
  );
  expect(order.status, JSON.stringify(order.body)).toBe(201);
  const bill = (await c.get(`/sessions/${sessionId}/bill`)).body;
  const paid = await c.post(
    `/sessions/${sessionId}/checkout/cash`,
    { amountReceivedYen: 100_000, expectedTotalYen: bill.totalYen },
    idem(),
  );
  expect(paid.status, JSON.stringify(paid.body)).toBe(201);
  return { receiptId: paid.body.receiptId as string, bill };
}

const tomorrow = () =>
  new Date(Date.now() + 86_400_000).toLocaleDateString("sv-SE", { timeZone: "Asia/Tokyo" });
const inDays = (n: number) =>
  new Date(Date.now() + n * 86_400_000).toLocaleDateString("sv-SE", { timeZone: "Asia/Tokyo" });

beforeAll(async () => {
  h = await createHarness();
  A = await h.fixture({ planCode: "standard" });
  A2 = await addBranchFixture(h.migratorDb, A, {
    slug: randomUUID().slice(0, 8),
    password: TEST_PASSWORD,
    alsoMembers: [{ userId: A.users.owner.id, role: "owner" }],
  });
  R2 = await h.fixture();
  R3 = await h.fixture({ subscriptionStatus: "suspended" });
  owner = await loginStaff(h.app, A.users.owner.email, TEST_PASSWORD, { locationId: A.locationId });
  ownerAtA2 = await loginStaff(h.app, A.users.owner.email, TEST_PASSWORD, {
    locationId: A2.locationId,
  });
  a2Owner = await loginStaff(h.app, A2.users.owner.email, TEST_PASSWORD);
  manager = await loginStaff(h.app, A.users.manager.email, TEST_PASSWORD);
  cashier = await loginStaff(h.app, A.users.cashier.email, TEST_PASSWORD);
  r2Owner = await loginStaff(h.app, R2.users.owner.email, TEST_PASSWORD);
});
afterAll(async () => h.close());

// =====================================================================================================================
describe("reading settings", () => {
  it("shows the current restaurant and branch, provisioned tax defaults, and nothing FORRES-internal", async () => {
    const s = await settings(owner);
    expect(s.permissions).toEqual({ canManage: true, canManageRestaurant: true });
    expect(s.branch).toMatchObject({ id: A.locationId, timeZone: "Asia/Tokyo", version: 1 });
    expect(s.tax.pricesIncludeTax).toBe(true);
    const rates = (
      s.tax.rates as { code: string; kind: string; rateBp: number; removable: boolean }[]
    ).map(({ code, kind, rateBp, removable }) => ({ code, kind, rateBp, removable }));
    expect(rates).toEqual([
      { code: "standard", kind: "standard", rateBp: 1000, removable: false },
      { code: "reduced", kind: "reduced", rateBp: 800, removable: false },
    ]);
    expect(s.subscription.planCode).toBe("standard");
    expect(s.hours).toMatchObject({ weekly: [], version: 1, status: { open: false } });
    expect(Object.keys(s.restaurant)).not.toContain("notes");
    expect(JSON.stringify(s)).not.toMatch(/notes|operator|password|token/i);
  });

  it("managers may view but not change; cashier, waiter and kitchen may not even view", async () => {
    const s = await settings(manager);
    expect(s.permissions).toEqual({ canManage: false, canManageRestaurant: false });
    for (const role of ["cashier", "waiter", "kitchen"] as const) {
      const c = await loginStaff(h.app, A.users[role].email, TEST_PASSWORD);
      expect((await c.get("/settings")).status).toBe(403);
    }
  });
});

// =====================================================================================================================
describe("permissions: direct API mutations", () => {
  const mutations = (version = 1) =>
    [
      ["patch", "/settings/restaurant", { version, name: "乗っ取り" }],
      ["patch", "/settings/branch", { version, phone: "03-0000-0000" }],
      ["put", "/settings/hours", { version, weekly: [] }],
      ["post", "/settings/special-days", { date: tomorrow(), closed: true, periods: [] }],
      ["post", "/settings/tax-rates", { rateBp: 500 }],
      ["patch", "/settings/receipt", { version, footer: "x" }],
    ] as const;

  it.each(["manager", "cashier", "waiter", "kitchen"] as const)(
    "a %s cannot change any setting",
    async (role) => {
      const c =
        role === "manager" ? manager : await loginStaff(h.app, A.users[role].email, TEST_PASSWORD);
      for (const [method, path, body] of mutations()) {
        const res = await c[method](path, body);
        expect(res.status, `${role} ${path}`).toBe(403);
      }
      const s = await settings(owner);
      expect(s.branch.phone).toBeNull();
      expect(s.receipt.footer).toBeNull();
    },
  );

  it("an owner of only one branch cannot change restaurant-wide information", async () => {
    const s = await settings(a2Owner);
    expect(s.permissions).toEqual({ canManage: true, canManageRestaurant: false });
    const res = await a2Owner.patch("/settings/restaurant", {
      version: s.restaurant.version,
      name: "支店オーナーの変更",
    });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe("restaurant_wide_permission_required");
  });
});

// =====================================================================================================================
describe("restaurant and branch information", () => {
  it("the owner edits restaurant information; a stale save is refused; one audit event per save", async () => {
    const s = await settings(owner);
    const v = s.restaurant.version as number;
    const ok = await owner.patch("/settings/restaurant", {
      version: v,
      name: "和食処 さくら",
      legalName: "株式会社さくら",
      contactEmail: "info@sakura.example.test",
    });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body).toEqual({
      version: v + 1,
      changed: ["name", "legalName", "contactEmail"],
    });
    const stale = await owner.patch("/settings/restaurant", { version: v, name: "古い値" });
    expect(stale.status).toBe(409);
    expect(stale.body.error).toMatchObject({
      code: "version_conflict",
      details: { currentVersion: v + 1 },
    });
    expect((await settings(owner)).restaurant).toMatchObject({
      name: "和食処 さくら",
      legalName: "株式会社さくら",
      version: v + 1,
    });
    const events = (await auditOf(A.tenantId)).filter(
      (e) => e.action === "settings.restaurant.updated",
    );
    expect(events).toHaveLength(1);
    // Contact values are personal data: the field is named, the value is not recorded.
    expect(events[0]?.metadata).toMatchObject({
      fields: ["name", "legalName", "contactEmail"],
      after: { name: "和食処 さくら", legalName: "株式会社さくら" },
    });
    expect(JSON.stringify(events[0]?.metadata)).not.toContain("info@sakura");
  });

  it("branch information is saved for the CURRENT branch only; the other branch is untouched", async () => {
    const before = await settings(ownerAtA2);
    const res = await owner.patch("/settings/branch", {
      version: (await settings(owner)).branch.version,
      name: "本店",
      address: "東京都渋谷区神南1-2-3",
      phone: "03-1234-5678",
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const a = await settings(owner);
    expect(a.branch).toMatchObject({ name: "本店", phone: "03-1234-5678" });
    const a2 = await settings(ownerAtA2);
    expect(a2.branch).toEqual(before.branch);
    // The same owner at A2 edits A2, with A2's own version.
    const a2Save = await ownerAtA2.patch("/settings/branch", {
      version: a2.branch.version,
      name: "二号店",
    });
    expect(a2Save.status).toBe(200);
    expect((await settings(owner)).branch.name).toBe("本店");
    // There is no way to address another branch: unknown fields are refused.
    const guessed = await owner.patch("/settings/branch", {
      version: a.branch.version,
      locationId: A2.locationId,
      name: "X",
    });
    expect(guessed.status).toBe(400);
  });

  it("rejects invalid and oversized values", async () => {
    const v = (await settings(owner)).branch.version as number;
    for (const body of [
      { version: v, phone: "<script>" },
      { version: v, address: "あ".repeat(301) },
      { version: v, name: "" },
      { version: v },
    ])
      expect((await owner.patch("/settings/branch", body)).status).toBe(400);
  });
});

// =====================================================================================================================
describe("opening hours", () => {
  const WEEK = [
    { dayOfWeek: 1, startTime: "11:00", endTime: "14:30" },
    { dayOfWeek: 1, startTime: "17:00", endTime: "22:00" },
    { dayOfWeek: 5, startTime: "17:00", endTime: "01:00" },
  ];

  it("saves lunch + dinner, closed days and an overnight period; overlaps are refused", async () => {
    const v = (await settings(owner)).hours.version as number;
    const bad = await owner.put("/settings/hours", {
      version: v,
      weekly: [...WEEK, { dayOfWeek: 6, startTime: "00:30", endTime: "02:00" }],
    });
    expect(bad.status).toBe(400);
    expect(bad.body.error.details).toEqual({ hours: "overlapping_windows" });
    const ok = await owner.put("/settings/hours", { version: v, weekly: WEEK });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    const s = await settings(owner);
    expect(s.hours.weekly).toEqual(WEEK);
    expect(s.hours.version).toBe(v + 1);
    // A2 keeps its own (empty) hours.
    expect((await settings(ownerAtA2)).hours.weekly).toEqual([]);
  });

  it("two concurrent saves of the same version: exactly one wins, exactly one audit event", async () => {
    const v = (await settings(owner)).hours.version as number;
    const auditBefore = (await auditOf(A.tenantId)).filter(
      (e) => e.action === "settings.hours.updated",
    ).length;
    const [x, y] = await Promise.all([
      owner.put("/settings/hours", { version: v, weekly: WEEK.slice(0, 2) }),
      owner.put("/settings/hours", { version: v, weekly: WEEK.slice(2) }),
    ]);
    expect([x.status, y.status].sort()).toEqual([200, 409]);
    const auditAfter = (await auditOf(A.tenantId)).filter(
      (e) => e.action === "settings.hours.updated",
    ).length;
    expect(auditAfter - auditBefore).toBe(1);
    const winner = x.status === 200 ? WEEK.slice(0, 2) : WEEK.slice(2);
    expect((await settings(owner)).hours.weekly).toEqual(winner);
    // Restore the full week for later tests.
    await owner.put("/settings/hours", {
      version: (await settings(owner)).hours.version,
      weekly: WEEK,
    });
  });

  it("special closures and special opening hours, with validation and concurrency", async () => {
    const closed = await owner.post("/settings/special-days", {
      date: tomorrow(),
      closed: true,
      periods: [],
      note: "臨時休業",
    });
    expect(closed.status, JSON.stringify(closed.body)).toBe(201);
    expect(closed.body).toMatchObject({ date: tomorrow(), closed: true, periods: [], version: 1 });
    const dup = await owner.post("/settings/special-days", {
      date: tomorrow(),
      closed: false,
      periods: [{ startTime: "10:00", endTime: "15:00" }],
    });
    expect(dup.status).toBe(409);
    expect(dup.body.error.code).toBe("special_day_exists");

    const holiday = await owner.post("/settings/special-days", {
      date: inDays(3),
      closed: false,
      periods: [
        { startTime: "11:00", endTime: "15:00" },
        { startTime: "17:00", endTime: "00:30" },
      ],
      note: "祝日営業",
    });
    expect(holiday.status, JSON.stringify(holiday.body)).toBe(201);

    for (const body of [
      { date: inDays(4), closed: true, periods: [{ startTime: "10:00", endTime: "12:00" }] },
      { date: inDays(4), closed: false, periods: [] },
      { date: inDays(-2), closed: true, periods: [] },
      { date: "2026-02-30", closed: true, periods: [] },
      { date: inDays(4), closed: true, periods: [], note: "あ".repeat(201) },
    ])
      expect((await owner.post("/settings/special-days", body)).status, JSON.stringify(body)).toBe(
        400,
      );

    // Update with the current version, then a stale one.
    const upd = await owner.put(`/settings/special-days/${closed.body.id as string}`, {
      version: 1,
      closed: false,
      periods: [{ startTime: "17:00", endTime: "21:00" }],
      note: "夜のみ営業",
    });
    expect(upd.status).toBe(200);
    expect(upd.body).toMatchObject({ closed: false, version: 2 });
    const stale = await owner.put(`/settings/special-days/${closed.body.id as string}`, {
      version: 1,
      closed: true,
      periods: [],
    });
    expect(stale.status).toBe(409);

    const listed = (await settings(owner)).hours.specialDays as { date: string }[];
    expect(listed.map((d) => d.date)).toEqual([tomorrow(), inDays(3)]);
    // The other branch is unaffected.
    expect((await settings(ownerAtA2)).hours.specialDays).toEqual([]);

    expect(
      (await owner.del(`/settings/special-days/${holiday.body.id as string}`, { version: 1 }))
        .status,
    ).toBe(204);
    expect(((await settings(owner)).hours.specialDays as unknown[]).length).toBe(1);
  });

  it("opening hours never restrict dine-in ordering (enforcement is not an approved policy)", async () => {
    // Every day closed except Monday lunch: staff can still open a table and order at any time.
    await owner.put("/settings/hours", {
      version: (await settings(owner)).hours.version,
      weekly: [{ dayOfWeek: 1, startTime: "11:00", endTime: "11:30" }],
    });
    const { bill } = await settleOneItem(cashier, A, 6);
    expect(bill.totalYen).toBe(A.menu[0]!.priceYen * 2);
    await owner.put("/settings/hours", {
      version: (await settings(owner)).hours.version,
      weekly: WEEK,
    });
  });
});

// =====================================================================================================================
describe("tax rates", () => {
  it("adds a rate exactly (integer basis points), refuses duplicates, protects defaults and used rates", async () => {
    const created = await owner.post("/settings/tax-rates", { rateBp: 850 });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    expect(created.body).toMatchObject({ code: "custom_850", rateBp: 850 });
    const dup = await owner.post("/settings/tax-rates", { rateBp: 1000 });
    expect(dup.status).toBe(409);
    expect(dup.body.error).toMatchObject({
      code: "tax_rate_exists",
      details: { code: "standard" },
    });
    for (const rateBp of [8.5, -1, 10_001, "10"])
      expect((await owner.post("/settings/tax-rates", { rateBp })).status).toBe(400);

    const rates = (await settings(owner)).tax.rates as { id: string; code: string }[];
    const standard = rates.find((r) => r.code === "standard")!;
    const del = await owner.del(`/settings/tax-rates/${standard.id}`);
    expect(del.status).toBe(409);
    expect(del.body.error.code).toBe("tax_rate_protected");

    // A custom rate used by a menu item cannot be removed.
    await h.migratorDb.transaction().execute(async (tx) => {
      await sql`SELECT set_config('app.tenant_id', ${A.tenantId}, true)`.execute(tx);
      await tx
        .updateTable("menu_items")
        .set({ takeout_tax_rate_id: created.body.id as string })
        .where("id", "=", A.menu[1]!.id)
        .execute();
    });
    const used = await owner.del(`/settings/tax-rates/${created.body.id as string}`);
    expect(used.status).toBe(409);
    expect(used.body.error).toMatchObject({ code: "tax_rate_in_use", details: { menuItems: 1 } });

    // An unused custom rate can go.
    const spare = await owner.post("/settings/tax-rates", { rateBp: 0 });
    expect((await owner.del(`/settings/tax-rates/${spare.body.id as string}`)).status).toBe(204);
    // Another branch's / restaurant's rate cannot be addressed.
    const a2Rate = ((await settings(ownerAtA2)).tax.rates as { id: string }[])[0]!;
    expect((await owner.del(`/settings/tax-rates/${a2Rate.id}`)).status).toBe(404);
    expect((await r2Owner.del(`/settings/tax-rates/${created.body.id as string}`)).status).toBe(
      404,
    );
  });

  it("tax changes never rewrite history; POS totals still use the line's own snapshot", async () => {
    const { receiptId, bill } = await settleOneItem(cashier, A, 7);
    const before = (await owner.get(`/receipts/${receiptId}`)).body;
    expect(bill.taxBreakdown).toEqual([
      {
        rateBp: 1000,
        baseYen: bill.totalYen,
        taxYen: Math.floor((bill.totalYen * 1000) / 11000),
      },
    ]);
    // Add and remove rates after the sale.
    const r = await owner.post("/settings/tax-rates", { rateBp: 1200 });
    await owner.del(`/settings/tax-rates/${r.body.id as string}`);
    expect((await owner.get(`/receipts/${receiptId}`)).body).toEqual(before);
    const lines = await h.asTenant(A.tenantId, (tx) =>
      tx.selectFrom("order_items").select("tax_rate_bp").execute(),
    );
    expect(lines.length).toBeGreaterThan(0);
    expect(new Set(lines.map((l) => l.tax_rate_bp))).toEqual(new Set([1000]));
  });
});

// =====================================================================================================================
describe("receipt display", () => {
  it("applies to NEW receipts only; issued receipts never change; text is stored as given, never as markup", async () => {
    const { receiptId: oldId } = await settleOneItem(cashier, A, 8);
    const oldBody = (await owner.get(`/receipts/${oldId}`)).body;
    expect(oldBody.body).not.toHaveProperty("address");

    const v = (await settings(owner)).receipt.version as number;
    const save = await owner.patch("/settings/receipt", {
      version: v,
      header: "<b>いつもありがとうございます</b>",
      footer: "またのお越しを\nお待ちしております",
      showRestaurantName: true,
      showAddress: true,
      showPhone: true,
    });
    expect(save.status, JSON.stringify(save.body)).toBe(200);
    expect(save.body.version).toBe(v + 1);
    expect((await owner.patch("/settings/receipt", { version: v, footer: "stale" })).status).toBe(
      409,
    );
    expect(
      (await owner.patch("/settings/receipt", { version: v + 1, footer: "あ".repeat(501) })).status,
    ).toBe(400);

    const { receiptId: newId } = await settleOneItem(cashier, A, 9);
    const fresh = (await owner.get(`/receipts/${newId}`)).body.body;
    expect(fresh).toMatchObject({
      restaurantName: "和食処 さくら",
      locationName: "本店",
      address: "東京都渋谷区神南1-2-3",
      phone: "03-1234-5678",
      header: "<b>いつもありがとうございます</b>",
      footer: "またのお越しを\nお待ちしております",
    });
    // The receipt issued before the change is byte-for-byte the same.
    expect((await owner.get(`/receipts/${oldId}`)).body).toEqual(oldBody);
    // A2's receipt settings are independent.
    expect((await settings(ownerAtA2)).receipt).toMatchObject({
      header: null,
      footer: null,
      showAddress: false,
    });
  });
});

// =====================================================================================================================
describe("operational preferences", () => {
  const qrTable = async (f: TenantFixture) =>
    (
      await request(h.app)
        .get(`/api/v1/public/tables/${f.tables[0]!.qrToken}`)
        .set("Origin", ORIGIN)
    ).body;

  it("turning QR ordering off really stops QR orders; on again restores them", async () => {
    expect((await qrTable(A)).orderingEnabled).toBe(true);
    let v = (await settings(owner)).preferences.version as number;
    expect(
      (await owner.patch("/settings/branch", { version: v, qrOrderingEnabled: false })).status,
    ).toBe(200);
    expect((await qrTable(A)).orderingEnabled).toBe(false);
    v = (await settings(owner)).preferences.version as number;
    expect(
      (await owner.patch("/settings/branch", { version: v, qrOrderingEnabled: true })).status,
    ).toBe(200);
    expect((await qrTable(A)).orderingEnabled).toBe(true);
    const events = (await auditOf(A.tenantId)).filter(
      (e) => e.action === "settings.preferences.updated",
    );
    expect(events).toHaveLength(2);
  });

  it("a preference cannot switch on a feature the plan does not include", async () => {
    const r3Owner = await loginStaff(h.app, R3.users.owner.email, TEST_PASSWORD);
    const s = await settings(r3Owner);
    expect(s.preferences.qrOrderingEntitled).toBe(false);
    const off = await r3Owner.patch("/settings/branch", {
      version: s.preferences.version,
      qrOrderingEnabled: false,
    });
    expect(off.status).toBe(200);
    const on = await r3Owner.patch("/settings/branch", {
      version: off.body.version,
      qrOrderingEnabled: true,
    });
    expect(on.status).toBe(403);
    expect(on.body.error.code).toBe("feature_not_entitled");
  });
});

// =====================================================================================================================
describe("isolation", () => {
  it("restaurant 2 sees only its own settings and cannot reach restaurant 1's records", async () => {
    const s = await settings(r2Owner);
    expect(s.branch.id).toBe(R2.locationId);
    expect(s.restaurant.name).not.toBe("和食処 さくら");
    const aDay = ((await settings(owner)).hours.specialDays as { id: string }[])[0]!;
    expect(
      (
        await r2Owner.put(`/settings/special-days/${aDay.id}`, {
          version: 1,
          closed: true,
          periods: [],
        })
      ).status,
    ).toBe(404);
    expect((await r2Owner.del(`/settings/special-days/${aDay.id}`, { version: 1 })).status).toBe(
      404,
    );
    // The A2 session of the SAME owner cannot reach A's special day either (branch-bound session).
    expect((await ownerAtA2.del(`/settings/special-days/${aDay.id}`, { version: 2 })).status).toBe(
      404,
    );
  });

  it("the database itself hides other restaurants' hours (RLS) and refuses cross-branch rows", async () => {
    const seenByR2 = await h.asTenant(R2.tenantId, (tx) =>
      tx.selectFrom("location_special_days").select("id").execute(),
    );
    expect(seenByR2).toEqual([]);
    const seenByA = await h.asTenant(A.tenantId, (tx) =>
      tx.selectFrom("location_operating_hours").select("location_id").execute(),
    );
    expect(new Set(seenByA.map((r) => r.location_id))).toEqual(new Set([A.locationId]));
    // A row claiming tenant R2 but pointing at branch A violates the composite foreign key.
    await expect(
      h.asTenant(R2.tenantId, (tx) =>
        tx
          .insertInto("location_operating_hours")
          .values({
            tenant_id: R2.tenantId,
            location_id: A.locationId,
            day_of_week: 1,
            start_time: "10:00",
            end_time: "11:00",
          })
          .execute(),
      ),
    ).rejects.toThrow();
  });
});

// =====================================================================================================================
describe("audit trail", () => {
  it("records actor, branch, session and category for every change, never credentials", async () => {
    const events = await auditOf(A.tenantId);
    const actions = new Set(events.map((e) => e.action));
    for (const a of [
      "settings.restaurant.updated",
      "settings.branch.updated",
      "settings.preferences.updated",
      "settings.hours.updated",
      "settings.special_day.created",
      "settings.special_day.updated",
      "settings.special_day.deleted",
      "settings.tax_rate.created",
      "settings.tax_rate.deleted",
      "settings.receipt.updated",
    ])
      expect(actions, a).toContain(a);
    for (const e of events) {
      expect(e.actor_id).toBe(A.users.owner.id);
      expect(e.metadata).toHaveProperty("sessionId");
      expect(e.metadata).toHaveProperty("category");
    }
    expect(JSON.stringify(events)).not.toMatch(/password|csrf|cookie/i);
  });
});
