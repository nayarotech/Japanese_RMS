/**
 * Time-limited plans (食べ放題 / 飲み放題) and the table 呼び出し (call staff) button.
 * Real PostgreSQL + HTTP API with a controllable server clock. Covers: admin plan CRUD and validation, the plan charge
 * (price per person x persons) on the bill, guests seeing only plan items at ¥0, the ラストオーダー phase, the
 * time-over lock, staff edits (persons, extension, cancel) and the staff-call flow.
 */
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { TenantFixture } from "../../src/infrastructure/database/fixtures.js";
import { type StaffClient, idem, joinAsGuest, loginStaff } from "../helpers/clients.js";
import { ORIGIN, type Harness, TEST_PASSWORD, createHarness } from "../helpers/harness.js";

let h: Harness;
let A: TenantFixture;
let manager: StaffClient;
let cashier: StaffClient;
let kitchen: StaffClient;
let offsetMs = 0;
let tableIdx = 0;
let planId: string;
let planVersion: number;
let inPlan: { id: string; priceYen: number };
let outOfPlan: { id: string; priceYen: number };

const MIN = 60_000;

async function openTable(guestCount = 3) {
  const t = A.tables[tableIdx++]!;
  const res = await cashier.post(`/tables/${t.id}/sessions`, { guestCount });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return { sessionId: res.body.session.id as string, qrToken: t.qrToken, tableId: t.id };
}

const publicTable = (qrToken: string, cookie?: string) => {
  const t = request(h.app).get(`/api/v1/public/tables/${qrToken}`);
  return cookie ? t.set("Cookie", cookie) : t;
};

const planBody = () => ({
  nameJa: "食べ放題 90分",
  nameEn: "All-you-can-eat 90 min",
  pricePerPersonYen: 3980,
  taxRateId: A.taxRates.standard,
  durationMinutes: 90,
  lastOrderMinutes: 30,
  itemIds: [inPlan.id],
});

beforeAll(async () => {
  h = await createHarness({ clock: () => new Date(Date.now() + offsetMs) });
  A = await h.fixture({ planCode: "standard" });
  [manager, cashier, kitchen] = await Promise.all([
    loginStaff(h.app, A.users.manager.email, TEST_PASSWORD),
    loginStaff(h.app, A.users.cashier.email, TEST_PASSWORD),
    loginStaff(h.app, A.users.kitchen.email, TEST_PASSWORD),
  ]);
  [inPlan, outOfPlan] = [A.menu[0]!, A.menu[1]!];
});
afterAll(async () => {
  await h.close();
});

describe("plans (admin)", () => {
  it("validates and creates a plan; kitchen cannot manage plans", async () => {
    const bad = [
      { ...planBody(), lastOrderMinutes: 90 }, // LO must be before the end
      { ...planBody(), pricePerPersonYen: 10.5 }, // integer yen
      { ...planBody(), durationMinutes: 5 },
      { ...planBody(), itemIds: [inPlan.id, inPlan.id] },
    ];
    for (const b of bad) {
      const res = await manager.post("/menu/plans", b);
      expect(res.status, JSON.stringify(b)).toBe(400);
    }
    expect((await kitchen.post("/menu/plans", planBody())).status).toBe(403);

    const created = await manager.post("/menu/plans", planBody());
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    planId = created.body.id as string;

    const list = await manager.get("/menu/plans");
    const plan = (list.body.plans as Record<string, unknown>[]).find((p) => p["id"] === planId)!;
    expect(plan).toMatchObject({
      pricePerPersonYen: 3980,
      durationMinutes: 90,
      lastOrderMinutes: 30,
      taxRateBp: 1000,
      itemIds: [inPlan.id],
      isActive: true,
    });
    planVersion = plan["version"] as number;
  });
});

describe("a plan running on a table", () => {
  it("adds the charge to the bill and shows guests only plan items at ¥0", async () => {
    offsetMs = 0;
    const { sessionId, qrToken } = await openTable(3);
    const before = await publicTable(qrToken);
    expect(before.body.plan).toBeNull();
    expect(
      (before.body.menu as { items: { id: string }[] }[]).flatMap((c) => c.items).length,
    ).toBeGreaterThan(1);

    const start = await cashier.post(`/sessions/${sessionId}/plan`, { planId, persons: 3 });
    expect(start.status, JSON.stringify(start.body)).toBe(201);
    expect(start.body.plan).toMatchObject({
      persons: 3,
      phase: "running",
      pricePerPersonYen: 3980,
    });

    // A second plan while one runs is refused.
    expect((await cashier.post(`/sessions/${sessionId}/plan`, { planId, persons: 3 })).status).toBe(
      409,
    );

    const detail = await cashier.get(`/sessions/${sessionId}`);
    expect(detail.body.plan).toMatchObject({ persons: 3 });
    expect(detail.body.bill.totalYen).toBe(3980 * 3);

    const pub = await publicTable(qrToken);
    const items = (pub.body.menu as { items: { id: string; priceYen: number }[] }[]).flatMap(
      (c) => c.items,
    );
    expect(items.map((i) => i.id)).toEqual([inPlan.id]);
    expect(items[0]!.priceYen).toBe(0);
    expect(pub.body.plan).toMatchObject({ name: { ja: "食べ放題 90分" }, phase: "running" });
    expect(pub.body.plan).not.toHaveProperty("pricePerPersonYen");

    // Guests order plan items at ¥0; anything else is refused.
    const guest = await joinAsGuest(h.app, qrToken);
    const ok = await guest.order([{ menuItemId: inPlan.id, quantity: 2 }]);
    expect(ok.status, JSON.stringify(ok.body)).toBe(201);
    const outside = await guest.order([{ menuItemId: outOfPlan.id, quantity: 1 }]);
    expect(outside.status).toBe(422);
    expect(outside.body.code ?? outside.body.error?.code).toBe("item_not_in_plan");

    const view = await guest.session();
    expect(view.body.plan).toMatchObject({ phase: "running" });
    expect(view.body.bill.totalYen).toBe(3980 * 3);

    // Staff may still add extras at normal price.
    const extra = await cashier.post(
      `/sessions/${sessionId}/orders`,
      { items: [{ menuItemId: outOfPlan.id, quantity: 1 }] },
      idem(),
    );
    expect(extra.status, JSON.stringify(extra.body)).toBe(201);
    const after = await cashier.get(`/sessions/${sessionId}`);
    expect(after.body.bill.totalYen).toBe(3980 * 3 + outOfPlan.priceYen);

    // The plan charge never reaches the kitchen.
    const tickets = await kitchen.get("/kitchen/tickets");
    const names = JSON.stringify(tickets.body);
    expect(names).not.toContain("食べ放題");
  });

  it("enters ラストオーダー, then locks guest ordering when time is up", async () => {
    offsetMs = 0;
    const { sessionId, qrToken } = await openTable(2);
    expect((await cashier.post(`/sessions/${sessionId}/plan`, { planId, persons: 2 })).status).toBe(
      201,
    );
    const guest = await joinAsGuest(h.app, qrToken);

    offsetMs = 65 * MIN;
    expect((await publicTable(qrToken)).body.plan.phase).toBe("last_order");
    expect((await guest.order([{ menuItemId: inPlan.id, quantity: 1 }])).status).toBe(201);

    offsetMs = 91 * MIN;
    expect((await publicTable(qrToken)).body.plan.phase).toBe("ended");
    const locked = await guest.order([{ menuItemId: inPlan.id, quantity: 1 }]);
    expect(locked.status).toBe(409);
    expect(locked.body.code ?? locked.body.error?.code).toBe("plan_time_over");

    // Staff extend by 30 minutes: ordering reopens.
    const cur = await cashier.get(`/sessions/${sessionId}/plan`);
    const ext = await cashier.patch(`/sessions/${sessionId}/plan`, {
      version: cur.body.plan.version,
      extendMinutes: 30,
    });
    expect(ext.status, JSON.stringify(ext.body)).toBe(200);
    expect((await guest.order([{ menuItemId: inPlan.id, quantity: 1 }])).status).toBe(201);
    offsetMs = 0;
  });

  it("changing persons re-prices the charge; cancelling voids it and restores the normal menu", async () => {
    offsetMs = 0;
    const { sessionId, qrToken } = await openTable(4);
    const start = await cashier.post(`/sessions/${sessionId}/plan`, { planId, persons: 4 });
    expect(start.status).toBe(201);

    const upd = await cashier.patch(`/sessions/${sessionId}/plan`, {
      version: start.body.plan.version,
      persons: 2,
    });
    expect(upd.status, JSON.stringify(upd.body)).toBe(200);
    expect((await cashier.get(`/sessions/${sessionId}`)).body.bill.totalYen).toBe(3980 * 2);

    const cancel = await cashier.del(`/sessions/${sessionId}/plan`, {
      version: upd.body.plan.version,
      reason: "wrong table",
    });
    expect(cancel.status, JSON.stringify(cancel.body)).toBe(204);
    const detail = await cashier.get(`/sessions/${sessionId}`);
    expect(detail.body.plan).toBeNull();
    expect(detail.body.bill.totalYen).toBe(0);
    const pub = await publicTable(qrToken);
    expect(pub.body.plan).toBeNull();
    expect(
      (pub.body.menu as { items: unknown[] }[]).flatMap((c) => c.items).length,
    ).toBeGreaterThan(1);
  });

  it("a used plan cannot be deleted, only deactivated; inactive plans cannot start", async () => {
    const del = await manager.del(`/menu/plans/${planId}`, { version: planVersion });
    expect(del.status).toBe(409);
    const off = await manager.put(`/menu/plans/${planId}`, {
      ...planBody(),
      isActive: false,
      version: planVersion,
    });
    expect(off.status, JSON.stringify(off.body)).toBe(204);
    expect(
      ((await cashier.get("/menu/plans?active=1")).body.plans as { id: string }[]).some(
        (p) => p.id === planId,
      ),
    ).toBe(false);
    const { sessionId } = await openTable(2);
    expect((await cashier.post(`/sessions/${sessionId}/plan`, { planId, persons: 2 })).status).toBe(
      422,
    );
  });
});

describe("call staff (呼び出し)", () => {
  it("guest calls, floor shows it, staff acknowledge", async () => {
    const { sessionId, qrToken, tableId } = await openTable(2);
    const guest = await joinAsGuest(h.app, qrToken);
    const call = () =>
      request(h.app)
        .post("/api/v1/public/session/call-staff")
        .set("Cookie", guest.cookie)
        .set("Origin", ORIGIN)
        .set("X-CSRF-Token", guest.csrf)
        .send({});
    const res = await call();
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.calledAt).toBeTruthy();

    const events = await h.relayDb
      .selectFrom("outbox_events")
      .select("payload")
      .where("event_type", "=", "table.staff_called")
      .execute();
    expect(
      events.some((e) => (e.payload as { tableSessionId: string }).tableSessionId === sessionId),
    ).toBe(true);

    const floor = await cashier.get("/floor/tables");
    const t = (
      floor.body.tables as { id: string; session: { staffCalledAt: string | null } }[]
    ).find((x) => x.id === tableId)!;
    expect(t.session.staffCalledAt).toBeTruthy();
    expect((await guest.session()).body.staffCalledAt).toBeTruthy();

    expect((await cashier.post(`/sessions/${sessionId}/staff-call/ack`)).status).toBe(204);
    expect((await guest.session()).body.staffCalledAt).toBeNull();

    // Without CSRF the call is refused.
    const noCsrf = await request(h.app)
      .post("/api/v1/public/session/call-staff")
      .set("Cookie", guest.cookie)
      .set("Origin", ORIGIN)
      .send({});
    expect(noCsrf.status).toBe(403);
  });
});

describe("admin live customer preview", () => {
  it("returns the guest read model, with plan simulation and hidden items; staff only", async () => {
    expect((await request(h.app).get("/api/v1/menu/customer-preview")).status).toBe(401);

    const base = await manager.get("/menu/customer-preview");
    expect(base.status, JSON.stringify(base.body)).toBe(200);
    expect(base.body).toMatchObject({ preview: true, plan: null, orderingEnabled: true });
    const ids = (base.body.menu as { items: { id: string }[] }[]).flatMap((c) =>
      c.items.map((i) => i.id),
    );
    expect(ids).toContain(outOfPlan.id);

    const withPlan = await manager.get(`/menu/customer-preview?planId=${planId}`);
    const planItems = (
      withPlan.body.menu as { items: { id: string; priceYen: number }[] }[]
    ).flatMap((c) => c.items);
    expect(planItems.map((i) => i.id)).toEqual([inPlan.id]);
    expect(planItems[0]!.priceYen).toBe(0);
    expect(withPlan.body.plan.phase).toBe("running");

    // Hide an item: gone from the preview unless hidden=1, where it is flagged.
    const hiddenItem = A.menu[2]!;
    const staffMenu = await manager.get("/menu");
    const it = (staffMenu.body.categories as { items: Record<string, unknown>[] }[])
      .flatMap((c) => c.items)
      .find((i) => i["id"] === hiddenItem.id)!;
    const name = it["name"] as { ja: string; en: string | null };
    const put = await manager.put(`/menu/items/${hiddenItem.id}`, {
      categoryId: it["categoryId"],
      priceYen: it["priceYen"],
      taxRateId: it["taxRateId"],
      nameJa: name.ja,
      nameEn: name.en,
      version: it["version"],
      isActive: false,
    });
    expect(put.status, JSON.stringify(put.body)).toBe(204);
    const flat = (r: request.Response) =>
      (r.body.menu as { items: { id: string; isHidden?: boolean }[] }[]).flatMap((c) => c.items);
    expect(
      flat(await manager.get("/menu/customer-preview")).some((i) => i.id === hiddenItem.id),
    ).toBe(false);
    const shown = flat(await manager.get("/menu/customer-preview?hidden=1")).find(
      (i) => i.id === hiddenItem.id,
    );
    expect(shown?.isHidden).toBe(true);

    expect((await manager.get("/menu/customer-preview?date=2026-02-31&time=12:00")).status).toBe(
      400,
    );
    expect((await manager.get("/menu/customer-preview?date=2026-12-10&time=12:00")).status).toBe(
      200,
    );
  });
});
