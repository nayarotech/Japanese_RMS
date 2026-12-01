/**
 * Menu scheduling and availability, end to end against real PostgreSQL (RLS on) and the real HTTP API, with an
 * injected SERVER clock (Asia/Tokyo branch). Covers: lunch/dinner/all-day/custom menus, item assignment (one item on
 * several menus), weekday/weekend/multi-window/overnight schedules, exact boundaries, POS + table QR + pickup +
 * delivery enforcement, stale carts at a transition, closed stores, admin disable/edit/delete, preview, migration of
 * existing menus, cross-tenant isolation, permissions, concurrent edits, audit/outbox, and that price snapshots,
 * kitchen tickets and checkout are unchanged.
 */
import { sql } from "kysely";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { TenantFixture } from "../../src/infrastructure/database/fixtures.js";
import { DEFAULT_MENU_BACKFILL_SQL } from "../../src/infrastructure/database/migrations/2026113001_menu_scheduling.js";
import { type StaffClient, idem, joinAsGuest, loginStaff } from "../helpers/clients.js";
import { type Harness, TEST_PASSWORD, createHarness } from "../helpers/harness.js";
import { demoAddress, randomPhone, storefront } from "../helpers/online.js";

/** Tokyo wall clock. 2026-11-30 = Monday, 12-04 = Friday, 12-05 = Saturday, 12-06 = Sunday. */
const jst = (local: string) => new Date(`${local}+09:00`);
let now = jst("2026-11-30T12:30:00");
const setClock = (local: string) => {
  now = jst(local);
};

let h: Harness;
let A: TenantFixture;
let B: TenantFixture;
let manager: StaffClient;
let owner: StaffClient;
let cashier: StaffClient;
let waiter: StaffClient;
let kitchen: StaffClient;
let managerB: StaffClient;
let shop: ReturnType<typeof storefront>;

const item = (f: TenantFixture, nameEn: string) => {
  const m = f.menu.find((x) => x.nameEn === nameEn);
  if (!m) throw new Error(`no ${nameEn}`);
  return m;
};
const ids = (...names: string[]) => names.map((n) => item(A, n).id);

const WEEKDAYS = [1, 2, 3, 4, 5];
const EVERY_DAY = [0, 1, 2, 3, 4, 5, 6];
const win = (dayOfWeek: number, startTime: string, endTime: string, isActive = true) => ({
  dayOfWeek,
  startTime,
  endTime,
  isActive,
});
const menuBody = (over: Record<string, unknown>) => ({
  nameJa: "メニュー",
  nameEn: null,
  descriptionJa: null,
  descriptionEn: null,
  menuType: "custom",
  availabilityMode: "scheduled",
  isActive: true,
  displayOrder: 10,
  schedules: [],
  itemIds: [],
  ...over,
});

const menuIds: Record<string, string> = {};
let tableIdx = 0;
async function openTable(by: StaffClient = cashier) {
  const t = A.tables[tableIdx++]!;
  const res = await by.post(`/tables/${t.id}/sessions`, { guestCount: 2 });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.session.id as string;
}
const posOrder = (sessionId: string, menuItemIds: string[], by: StaffClient = cashier) =>
  by.post(
    `/sessions/${sessionId}/orders`,
    { items: menuItemIds.map((menuItemId) => ({ menuItemId, quantity: 1 })) },
    idem(),
  );
const orderable = async (c: StaffClient = cashier) => {
  const res = await c.get("/menu/orderable");
  expect(res.status).toBe(200);
  return {
    body: res.body,
    available: (res.body.availability.menus as { id: string; isAvailable: boolean }[])
      .filter((m) => m.isAvailable)
      .map((m) => m.id),
    itemIds: new Set(
      (res.body.categories as { items: { id: string }[] }[]).flatMap((c) =>
        c.items.map((i) => i.id),
      ),
    ),
  };
};
const menusOf = async (c: StaffClient) => (await c.get("/menus")).body;
const menuById = async (id: string) =>
  ((await menusOf(manager)).menus as { id: string; version: number }[]).find((m) => m.id === id)!;

beforeAll(async () => {
  h = await createHarness({ clock: () => now });
  [A, B] = await Promise.all([
    h.fixture({ planCode: "standard", online: true }),
    h.fixture({ planCode: "standard", online: true }),
  ]);
  [manager, owner, cashier, waiter, kitchen, managerB] = await Promise.all([
    loginStaff(h.app, A.users.manager.email, TEST_PASSWORD),
    loginStaff(h.app, A.users.owner.email, TEST_PASSWORD),
    loginStaff(h.app, A.users.cashier.email, TEST_PASSWORD),
    loginStaff(h.app, A.users.waiter.email, TEST_PASSWORD),
    loginStaff(h.app, A.users.kitchen.email, TEST_PASSWORD),
    loginStaff(h.app, B.users.manager.email, TEST_PASSWORD),
  ]);
  shop = storefront(h.app, A.storeToken!);
});
afterAll(async () => h.close());

// ---------------------------------------------------------------- setup through the admin API

describe("restaurant admin: menus, schedules and item assignment", () => {
  it("23. existing items start on ONE All-Day menu (migration default), nothing disappears", async () => {
    const view = await menusOf(manager);
    expect(view.menus).toHaveLength(1);
    expect(view.menus[0]).toMatchObject({
      name: { ja: "終日メニュー", en: "All-Day Menu" },
      menuType: "all_day",
      availabilityMode: "operating_hours",
      isActive: true,
      schedules: [],
    });
    expect(view.menus[0].itemIds).toEqual(A.menu.map((m) => m.id)); // category order preserved
    expect(view.unassignedItemIds).toEqual([]);
    menuIds["allDay"] = view.menus[0].id;
    // Dine-in at 03:00 (no configured dine-in hours): everything is still orderable, exactly as before.
    setClock("2026-11-30T03:00:00");
    expect((await orderable()).itemIds.size).toBe(A.menu.length);
  });

  it("1. creates a Lunch menu (Japanese name, weekdays 11:00–15:00)", async () => {
    const res = await manager.post(
      "/menus",
      menuBody({
        nameJa: "ランチメニュー",
        nameEn: "Lunch",
        descriptionJa: "平日限定",
        menuType: "lunch",
        displayOrder: 1,
        schedules: WEEKDAYS.map((d) => win(d, "11:00", "15:00")),
        itemIds: ids("Daily lunch set", "Karaage set meal", "Green tea"),
      }),
    );
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    menuIds["lunch"] = res.body.id;
    const lunch = (await menusOf(manager)).menus.find((m: { id: string }) => m.id === res.body.id);
    expect(lunch).toMatchObject({
      name: { ja: "ランチメニュー", en: "Lunch" },
      description: { ja: "平日限定", en: null },
      menuType: "lunch",
      version: 1,
    });
    expect(lunch.schedules).toHaveLength(5);
    expect(lunch.schedules[0]).toMatchObject({
      dayOfWeek: 1,
      startTime: "11:00",
      endTime: "15:00",
      isOvernight: false,
    });
  });

  it("2. creates a Dinner menu (every day 17:00–22:00)", async () => {
    const res = await manager.post(
      "/menus",
      menuBody({
        nameJa: "ディナーメニュー",
        nameEn: "Dinner",
        menuType: "dinner",
        displayOrder: 2,
        schedules: EVERY_DAY.map((d) => win(d, "17:00", "22:00")),
        itemIds: ids("Grilled salmon set", "Draft beer (M)", "Green tea", "Shoyu ramen"),
      }),
    );
    expect(res.status).toBe(201);
    menuIds["dinner"] = res.body.id;
  });

  it("4. creates custom menus: an overnight Late Night Menu and weekend-only specials", async () => {
    const late = await owner.post(
      "/menus",
      menuBody({
        nameJa: "深夜メニュー",
        nameEn: "Late Night Menu",
        displayOrder: 3,
        schedules: [win(5, "22:00", "02:00")],
        itemIds: ids("Tempura soba"),
      }),
    );
    expect(late.status).toBe(201);
    menuIds["late"] = late.body.id;
    expect((await menuById(late.body.id)) as unknown).toMatchObject({
      schedules: [{ dayOfWeek: 5, startTime: "22:00", endTime: "02:00", isOvernight: true }],
    });
    const weekend = await manager.post(
      "/menus",
      menuBody({
        nameJa: "週末限定",
        nameEn: "Weekend Specials",
        displayOrder: 4,
        schedules: [6, 0].map((d) => win(d, "11:00", "16:00")),
        itemIds: ids("Tempura soba"),
      }),
    );
    expect(weekend.status).toBe(201);
    menuIds["weekend"] = weekend.body.id;
  });

  it("3/5/22. edits the All-Day menu to drinks, sides and desserts (item assignment + reorder)", async () => {
    const allDay = await menuById(menuIds["allDay"]!);
    const itemIds = ids(
      "Matcha ice cream",
      "Edamame",
      "Dashimaki tamago",
      "Oolong tea",
      "Green tea",
      "Highball",
      "Warabi mochi",
    );
    const res = await manager.put(`/menus/${allDay.id}`, {
      ...menuBody({
        nameJa: "終日メニュー",
        nameEn: "All-Day Menu",
        menuType: "all_day",
        availabilityMode: "operating_hours",
        displayOrder: 0,
        itemIds,
      }),
      version: allDay.version,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.version).toBe(allDay.version + 1);
    expect((await menusOf(manager)).menus[0].itemIds).toEqual(itemIds); // explicit order kept
  });

  it("6. the same item (green tea) sits on Lunch, Dinner and All-Day without being duplicated", async () => {
    const tea = item(A, "Green tea").id;
    const menus = (await menusOf(manager)).menus as { id: string; itemIds: string[] }[];
    expect(
      menus
        .filter((m) => m.itemIds.includes(tea))
        .map((m) => m.id)
        .sort(),
    ).toEqual([menuIds["allDay"], menuIds["lunch"], menuIds["dinner"]].sort());
    const count = await h.asTenant(A.tenantId, (tx) =>
      tx
        .selectFrom("menu_item_translations")
        .select((eb) => eb.fn.countAll<string>().as("n"))
        .where("locale", "=", "en")
        .where("name", "=", "Green tea")
        .executeTakeFirstOrThrow(),
    );
    expect(Number(count.n)).toBe(1);
  });

  it("rejects invalid schedules, duplicate names and schedules on operating-hours menus", async () => {
    const overlap = await manager.post(
      "/menus",
      menuBody({ nameJa: "重複", schedules: [win(1, "11:00", "15:00"), win(1, "14:00", "16:00")] }),
    );
    expect(overlap.status).toBe(422);
    expect(overlap.body.error).toMatchObject({
      code: "invalid_menu_schedule",
      details: { problem: "overlapping_windows" },
    });
    const empty = await manager.post(
      "/menus",
      menuBody({ nameJa: "空", schedules: [win(1, "11:00", "11:00")] }),
    );
    expect(empty.body.error.details.problem).toBe("empty_window");
    expect(
      (await manager.post("/menus", menuBody({ schedules: [win(1, "25:00", "26:00")] }))).status,
    ).toBe(400);
    const dup = await manager.post("/menus", menuBody({ nameJa: " ランチメニュー " }));
    expect(dup.status).toBe(409);
    expect(dup.body.error.code).toBe("menu_name_taken");
    const hoursWithSchedule = await manager.post(
      "/menus",
      menuBody({
        nameJa: "終日2",
        availabilityMode: "operating_hours",
        schedules: [win(1, "11:00", "12:00")],
      }),
    );
    expect(hoursWithSchedule.status).toBe(422);
    // A client may not sneak a time override into the menu body.
    expect(
      (await manager.post("/menus", menuBody({ nameJa: "x", serviceTime: "now" }))).status,
    ).toBe(400);
  });
});

// ---------------------------------------------------------------- POS + table QR (dine-in)

describe("dine-in availability (POS and table QR)", () => {
  it("18. POS at 12:30 Monday shows Lunch + All-Day; at 19:00 Dinner + All-Day", async () => {
    setClock("2026-11-30T12:30:00");
    const noon = await orderable();
    expect(noon.available).toEqual([menuIds["allDay"], menuIds["lunch"]]);
    expect(noon.itemIds.has(item(A, "Daily lunch set").id)).toBe(true);
    expect(noon.itemIds.has(item(A, "Grilled salmon set").id)).toBe(false);
    expect(noon.body.availability).toMatchObject({
      context: "STAFF_POS",
      timeZone: "Asia/Tokyo",
      serviceTime: jst("2026-11-30T12:30:00").toISOString(),
      nextChangeAt: jst("2026-11-30T15:00:00").toISOString(),
    });
    // Unavailable menus are listed (for "from 17:00" hints) but expose no items.
    const dinner = noon.body.availability.menus.find(
      (m: { id: string }) => m.id === menuIds["dinner"],
    );
    expect(dinner).toMatchObject({
      isAvailable: false,
      itemIds: [],
      nextAvailableAt: jst("2026-11-30T17:00:00").toISOString(),
    });

    setClock("2026-11-30T19:00:00");
    const evening = await orderable();
    expect(evening.available).toEqual([menuIds["allDay"], menuIds["dinner"]]);
    expect(evening.itemIds.has(item(A, "Grilled salmon set").id)).toBe(true);
    expect(evening.itemIds.has(item(A, "Daily lunch set").id)).toBe(false);
  });

  it("16/18. the backend rejects a dinner item sent from the POS at lunchtime (no staff bypass)", async () => {
    setClock("2026-11-30T12:30:00");
    const session = await openTable();
    const mixed = await posOrder(session, ids("Daily lunch set", "Grilled salmon set"));
    expect(mixed.status).toBe(422);
    expect(mixed.body.error).toMatchObject({
      code: "item_not_available_at_time",
      details: {
        menuItemIds: [item(A, "Grilled salmon set").id], // only the offending item: the rest is still valid
        context: "STAFF_POS",
        serviceTime: jst("2026-11-30T12:30:00").toISOString(),
      },
    });
    // The owner is not exempt either.
    expect((await posOrder(session, ids("Grilled salmon set"), owner)).status).toBe(422);
    expect((await cashier.get(`/sessions/${session}`)).body.orders).toHaveLength(0);
    const ok = await posOrder(session, ids("Daily lunch set", "Green tea"));
    expect(ok.status).toBe(201);
  });

  it("17. table QR: the guest menu follows the server clock and a guest cannot order dinner at lunch", async () => {
    setClock("2026-11-30T12:30:00");
    const qr = A.tables[tableIdx++]!.qrToken;
    const guest = await joinAsGuest(h.app, qr);
    const pub = await request(h.app).get(`/api/v1/public/tables/${qr}`).set("Cookie", guest.cookie);
    expect(pub.status).toBe(200);
    const visible = (pub.body.menu as { items: { id: string }[] }[]).flatMap((c) =>
      c.items.map((i) => i.id),
    );
    expect(visible).toContain(item(A, "Daily lunch set").id);
    expect(visible).not.toContain(item(A, "Grilled salmon set").id);
    expect(pub.body.availability.context).toBe("DINE_IN_QR");
    expect(
      (pub.body.availability.menus as { isAvailable: boolean; id: string }[])
        .filter((m) => m.isAvailable)
        .map((m) => m.id),
    ).toEqual([menuIds["allDay"], menuIds["lunch"]]);

    // Picking the dinner "tab" on the client changes nothing: the server decides.
    const res = await guest.order([{ menuItemId: item(A, "Grilled salmon set").id, quantity: 1 }]);
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe("item_not_available_at_time");
    expect(
      (await guest.order([{ menuItemId: item(A, "Karaage set meal").id, quantity: 1 }])).status,
    ).toBe(201);
  });

  it("11/12/21. exact boundaries and a cart that goes stale at 15:00", async () => {
    const qr = A.tables[tableIdx++]!.qrToken;
    const guest = await joinAsGuest(h.app, qr);
    const lunchSet = item(A, "Daily lunch set").id;
    setClock("2026-11-30T10:59:59");
    expect((await guest.order([{ menuItemId: lunchSet, quantity: 1 }])).status).toBe(422);
    setClock("2026-11-30T11:00:00");
    expect((await guest.order([{ menuItemId: lunchSet, quantity: 1 }])).status).toBe(201);
    // 14:55: the customer adds the lunch curry (it is on the menu they see)…
    setClock("2026-11-30T14:55:00");
    const menuAt1455 = await request(h.app).get(`/api/v1/public/tables/${qr}`);
    expect(JSON.stringify(menuAt1455.body.menu)).toContain(lunchSet);
    setClock("2026-11-30T14:59:59");
    expect((await guest.order([{ menuItemId: lunchSet, quantity: 1 }])).status).toBe(201);
    // …and presses "Place order" at 15:02: rejected with a structured revalidation error, never silently sent.
    setClock("2026-11-30T15:00:00");
    const atEnd = await guest.order([
      { menuItemId: lunchSet, quantity: 1 },
      { menuItemId: item(A, "Edamame").id, quantity: 1 },
    ]);
    expect(atEnd.status).toBe(422);
    expect(atEnd.body.error.details.menuItemIds).toEqual([lunchSet]);
    setClock("2026-11-30T15:02:00");
    const late = await guest.order([{ menuItemId: lunchSet, quantity: 1 }]);
    expect(late.body.error.code).toBe("item_not_available_at_time");
    // The refreshed menu no longer offers it; valid items still order normally.
    const refreshed = await request(h.app).get(`/api/v1/public/tables/${qr}`);
    expect(JSON.stringify(refreshed.body.menu)).not.toContain(lunchSet);
    expect((await guest.order([{ menuItemId: item(A, "Edamame").id, quantity: 1 }])).status).toBe(
      201,
    );
  });

  it("7/8/9. weekday-only, weekend-only and multiple windows per day", async () => {
    setClock("2026-12-05T12:30:00"); // Saturday
    const sat = await orderable();
    expect(sat.available).toEqual([menuIds["allDay"], menuIds["weekend"]]);
    expect(sat.itemIds.has(item(A, "Daily lunch set").id)).toBe(false);
    expect(sat.itemIds.has(item(A, "Tempura soba").id)).toBe(true);
    setClock("2026-12-04T12:30:00"); // Friday
    expect((await orderable()).available).not.toContain(menuIds["weekend"]);

    // Saturday lunch in two windows: 11:00–14:00 and 14:30–16:00 (schedule editing).
    const weekend = await menuById(menuIds["weekend"]!);
    const edit = await manager.put(`/menus/${weekend.id}`, {
      ...menuBody({
        nameJa: "週末限定",
        nameEn: "Weekend Specials",
        displayOrder: 4,
        schedules: [win(6, "11:00", "14:00"), win(6, "14:30", "16:00"), win(0, "11:00", "16:00")],
        itemIds: ids("Tempura soba"),
      }),
      version: weekend.version,
    });
    expect(edit.status).toBe(200);
    setClock("2026-12-05T14:15:00");
    expect((await orderable()).available).not.toContain(menuIds["weekend"]);
    setClock("2026-12-05T14:30:00");
    expect((await orderable()).available).toContain(menuIds["weekend"]);
  });

  it("10. overnight Late Night Menu: Friday 22:00 until Saturday 02:00", async () => {
    const session = await openTable();
    const soba = ids("Tempura soba");
    setClock("2026-12-04T23:30:00");
    expect((await posOrder(session, soba)).status).toBe(201);
    setClock("2026-12-05T01:59:00");
    expect((await posOrder(session, soba)).status).toBe(201);
    setClock("2026-12-05T02:00:00");
    expect((await posOrder(session, soba)).status).toBe(422);
    setClock("2026-12-03T23:30:00"); // Thursday night: not covered
    expect((await posOrder(session, soba)).status).toBe(422);
  });

  it("13. time zone: the branch clock decides, not UTC", async () => {
    // 02:30 UTC Monday is 11:30 in Tokyo: lunch is on.
    now = new Date("2026-11-30T02:30:00Z");
    expect((await orderable()).available).toContain(menuIds["lunch"]);
    // 15:30 UTC Sunday is 00:30 Monday in Tokyo: no lunch, no dinner.
    now = new Date("2026-11-29T15:30:00Z");
    expect((await orderable()).available).toEqual([menuIds["allDay"]]);
  });

  it("15. a menu disabled by the admin disappears immediately and its items are rejected", async () => {
    setClock("2026-11-30T12:30:00");
    const lunch = await menuById(menuIds["lunch"]!);
    const off = await manager.put(`/menus/${lunch.id}`, {
      ...menuBody({
        nameJa: "ランチメニュー",
        nameEn: "Lunch",
        descriptionJa: "平日限定",
        menuType: "lunch",
        displayOrder: 1,
        isActive: false,
        schedules: WEEKDAYS.map((d) => win(d, "11:00", "15:00")),
        itemIds: ids("Daily lunch set", "Karaage set meal", "Green tea"),
      }),
      version: lunch.version,
    });
    expect(off.status).toBe(200);
    const pos = await orderable();
    expect(pos.body.availability.menus.map((m: { id: string }) => m.id)).not.toContain(lunch.id);
    const session = await openTable();
    expect((await posOrder(session, ids("Daily lunch set"))).status).toBe(422);
    expect((await posOrder(session, ids("Green tea"))).status).toBe(201); // still on All-Day
    // Re-enable for the following tests.
    const on = await manager.put(`/menus/${lunch.id}`, {
      ...menuBody({
        nameJa: "ランチメニュー",
        nameEn: "Lunch",
        menuType: "lunch",
        displayOrder: 1,
        schedules: WEEKDAYS.map((d) => win(d, "11:00", "15:00")),
        itemIds: ids("Daily lunch set", "Karaage set meal", "Green tea"),
      }),
      version: off.body.version,
    });
    expect(on.status).toBe(200);
  });

  it("preview shows a chosen day/time without changing live ordering", async () => {
    setClock("2026-11-30T19:00:00");
    const preview = await manager.get("/menus/preview?date=2026-11-30&time=12:30");
    expect(preview.status).toBe(200);
    expect(preview.body.preview).toBe(true);
    const live = (v: { menus: { id: string; isAvailable: boolean }[] }) =>
      v.menus.filter((m) => m.isAvailable).map((m) => m.id);
    expect(live(preview.body.dineIn)).toEqual([menuIds["allDay"], menuIds["lunch"]]);
    expect(live(preview.body.online)).toEqual([menuIds["allDay"], menuIds["lunch"]]);
    // Live ordering still follows the real (server) time: dinner now, lunch rejected.
    const session = await openTable();
    expect((await posOrder(session, ids("Daily lunch set"))).status).toBe(422);
    expect((await manager.get("/menus/preview?date=2026-02-31&time=12:30")).status).toBe(400);
    expect((await cashier.get("/menus/preview?date=2026-11-30&time=12:30")).status).toBe(403);
  });
});

// ---------------------------------------------------------------- online pickup and delivery

describe("online pickup and delivery", () => {
  const slotAt = (local: string) => jst(local).toISOString();
  const pickupBody = async (items: string[], pickupTime: string) => {
    const lines = items.map((menuItemId) => ({ menuItemId, quantity: 1 }));
    const quote = await shop.quote({ fulfillmentType: "pickup", items: lines, pickupTime });
    expect(quote.status, JSON.stringify(quote.body)).toBe(200);
    return {
      fulfillmentType: "pickup",
      items: lines,
      pickupTime,
      contact: { name: "Hanako", phone: randomPhone() },
      paymentMethod: "pay_on_pickup",
      expectedTotalYen: quote.body.totalYen as number,
    };
  };

  it("19. at 13:00 a customer can schedule dinner items for a 18:30 pickup (fulfilment time decides)", async () => {
    setClock("2026-11-30T13:00:00");
    const slot = slotAt("2026-11-30T18:30:00");
    const store = await request(h.app).get(
      `/api/v1/public/stores/${A.storeToken}?fulfillment=pickup&pickupTime=${encodeURIComponent(slot)}`,
    );
    expect(store.status).toBe(200);
    expect(store.body.menuFor).toEqual({ fulfillmentType: "pickup", pickupTime: slot });
    expect(store.body.availability).toMatchObject({
      context: "ONLINE_PICKUP",
      serviceTime: slot,
      browseOnly: false,
      nextChangeAt: null,
    });
    const visible = JSON.stringify(store.body.menu);
    expect(visible).toContain(item(A, "Grilled salmon set").id);
    expect(visible).not.toContain(item(A, "Daily lunch set").id);
    // Each slot is labelled with the menus available then.
    const i1830 = store.body.pickup.slots.indexOf(slot);
    const i1330 = store.body.pickup.slots.indexOf(slotAt("2026-11-30T13:30:00"));
    expect(store.body.pickup.slotMenuIds[i1830]).toEqual([menuIds["allDay"], menuIds["dinner"]]);
    expect(store.body.pickup.slotMenuIds[i1330]).toEqual([menuIds["allDay"], menuIds["lunch"]]);

    const placed = await shop.submit(await pickupBody(ids("Grilled salmon set"), slot));
    expect(placed.status, JSON.stringify(placed.body)).toBe(201);
    expect(placed.body.scheduledFor).toBe(slot);
  });

  it("19. revalidates against the chosen slot: dinner at 13:30 and lunch at 18:30 are both refused", async () => {
    setClock("2026-11-30T13:00:00");
    const lines = (n: string) => [{ menuItemId: item(A, n).id, quantity: 1 }];
    const q1 = await shop.quote({
      fulfillmentType: "pickup",
      items: lines("Grilled salmon set"),
      pickupTime: slotAt("2026-11-30T13:30:00"),
    });
    expect(q1.status).toBe(422);
    expect(q1.body.error).toMatchObject({
      code: "item_not_available_at_time",
      details: { context: "ONLINE_PICKUP", serviceTime: slotAt("2026-11-30T13:30:00") },
    });
    // Submit: lunch set for 18:30 (it IS lunchtime now, but not at pickup time).
    const body = {
      fulfillmentType: "pickup",
      items: lines("Daily lunch set"),
      pickupTime: slotAt("2026-11-30T18:30:00"),
      contact: { name: "Hanako", phone: randomPhone() },
      paymentMethod: "pay_on_pickup",
      expectedTotalYen: 1200,
    };
    const res = await shop.submit(body);
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe("item_not_available_at_time");
    // An arbitrary (non-slot) pickup time cannot be used to unlock a menu.
    const offSlot = await shop.quote({
      fulfillmentType: "pickup",
      items: lines("Grilled salmon set"),
      pickupTime: slotAt("2026-11-30T18:31:00"),
    });
    expect(offSlot.body.error.code).toBe("invalid_pickup_time");
    const browse = await request(h.app).get(
      `/api/v1/public/stores/${A.storeToken}?pickupTime=${encodeURIComponent(slotAt("2026-11-30T18:31:00"))}`,
    );
    expect(browse.body.menuFor.pickupTime).toBe(browse.body.pickup.slots[0]); // ignored: first slot
  });

  it("21. a pickup slot that changes menus makes the cart stale until it is fixed", async () => {
    setClock("2026-11-30T14:30:00"); // prep 10 min: 14:45 is a valid slot
    const body = await pickupBody(ids("Karaage set meal"), slotAt("2026-11-30T14:45:00"));
    // The customer dawdles; at 14:50 the 14:45 slot is gone (prep time) and must be re-chosen.
    setClock("2026-11-30T14:50:00");
    expect((await shop.submit(body)).body.error.code).toBe("invalid_pickup_time");
    // Choosing 15:15 makes the lunch item unavailable for that time: refused, never silently dropped.
    const res = await shop.submit({ ...body, pickupTime: slotAt("2026-11-30T15:15:00") });
    expect(res.status).toBe(422);
    expect(res.body.error.details.menuItemIds).toEqual(ids("Karaage set meal"));
  });

  it("20. delivery is ASAP: menus are checked at the time the order is placed (server clock)", async () => {
    const lines = [{ menuItemId: item(A, "Grilled salmon set").id, quantity: 2 }];
    const address = demoAddress("1500002");
    // 16:50: dinner starts at 17:00. The 40-minute estimate is not used to unlock dinner early.
    setClock("2026-11-30T16:50:00");
    const early = await shop.quote({ fulfillmentType: "delivery", items: lines, address });
    expect(early.status).toBe(422);
    expect(early.body.error.details).toMatchObject({
      context: "ONLINE_DELIVERY",
      serviceTime: jst("2026-11-30T16:50:00").toISOString(),
    });
    const store = (
      await request(h.app).get(`/api/v1/public/stores/${A.storeToken}?fulfillment=delivery`)
    ).body;
    expect(store.menuFor).toEqual({ fulfillmentType: "delivery", pickupTime: null });
    expect(store.availability.context).toBe("ONLINE_DELIVERY");
    expect(store.availability.nextChangeAt).toBe(jst("2026-11-30T17:00:00").toISOString());

    setClock("2026-11-30T17:00:00");
    const quote = await shop.quote({ fulfillmentType: "delivery", items: lines, address });
    expect(quote.status).toBe(200);
    const placed = await shop.submit({
      fulfillmentType: "delivery",
      items: lines,
      address,
      contact: { name: "Jiro", phone: randomPhone() },
      paymentMethod: "cash_on_delivery",
      expectedTotalYen: quote.body.totalYen,
    });
    expect(placed.status, JSON.stringify(placed.body)).toBe(201);
    // Existing delivery estimate policy unchanged: now + delivery prep minutes (40).
    expect(placed.body.scheduledFor).toBe(jst("2026-11-30T17:40:00").toISOString());
    // A client-supplied service time is not part of the contract.
    const sneaky = await shop.quote({
      fulfillmentType: "delivery",
      items: lines,
      address,
      serviceTime: jst("2026-11-30T19:00:00").toISOString(),
    });
    expect(sneaky.status).toBe(400);
  });

  it("14. closed outside online ordering hours: the All-Day menu does not make the store orderable", async () => {
    setClock("2026-11-30T21:00:00");
    const view = (await manager.get("/online/settings")).body;
    const limited = await manager.put("/online/settings", {
      version: view.version,
      settings: view.settings,
      hours: EVERY_DAY.map((weekday) => ({ weekday, opensAt: "11:00", closesAt: "22:00" })),
      tiers: view.tiers,
    });
    expect(limited.status).toBe(200);
    try {
      setClock("2026-11-30T23:00:00");
      const store = (await shop.store()).body;
      expect(store.state).toBe("closed");
      expect(store.availability.browseOnly).toBe(true);
      expect(store.availability.menus.every((m: { isAvailable: boolean }) => !m.isAvailable)).toBe(
        true,
      );
      expect(store.availability.nextChangeAt).toBe(jst("2026-12-01T11:00:00").toISOString());
      expect(store.menu.length).toBeGreaterThan(0); // browsable, not orderable
      const lines = [{ menuItemId: item(A, "Edamame").id, quantity: 5 }];
      const res = await shop.submit({
        fulfillmentType: "delivery",
        items: lines,
        address: demoAddress("1500002"),
        contact: { name: "Jiro", phone: randomPhone() },
        paymentMethod: "cash_on_delivery",
        expectedTotalYen: 1900,
      });
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe("store_closed");
      // Inside hours the All-Day items are orderable again (pickup at the next valid slot).
      setClock("2026-11-30T21:00:00");
      const open = (await shop.store()).body;
      expect(open.state).toBe("open");
      expect(
        open.availability.menus.find((m: { id: string }) => m.id === menuIds["allDay"]).isAvailable,
      ).toBe(true);
    } finally {
      const back = (await manager.get("/online/settings")).body;
      await manager.put("/online/settings", {
        version: back.version,
        settings: back.settings,
        hours: EVERY_DAY.map((weekday) => ({ weekday, opensAt: "00:00", closesAt: "24:00" })),
        tiers: back.tiers,
      });
    }
  });
});

// ---------------------------------------------------------------- unchanged financial / kitchen behaviour

describe("existing order, kitchen and checkout behaviour is unchanged", () => {
  it("27/28/29. snapshots survive menu changes; kitchen ticket as before; checkout after lunch ends", async () => {
    setClock("2026-11-30T12:30:00");
    const session = await openTable();
    const placed = await posOrder(session, ids("Daily lunch set", "Green tea"));
    expect(placed.status).toBe(201);
    const lines = placed.body.items as { menuItemId: string; unitPriceYen: number }[];
    expect(lines.map((l) => [l.menuItemId, l.unitPriceYen])).toEqual([
      [item(A, "Daily lunch set").id, 1200],
      [item(A, "Green tea").id, 250],
    ]);
    const billBefore = (await cashier.get(`/sessions/${session}/bill`)).body;

    // Kitchen: same ticket flow (starts preparing, one kitchen item per line).
    const ticket = (await kitchen.get("/kitchen/tickets")).body.tickets.find(
      (t: { orderId: string }) => t.orderId === placed.body.id,
    );
    expect(ticket).toMatchObject({ status: "preparing", source: "STAFF_POS" });
    expect(ticket.items).toHaveLength(2);

    // Lunch ends and the admin reshuffles menus: nothing about the placed order changes.
    setClock("2026-11-30T16:00:00");
    const lunch = await menuById(menuIds["lunch"]!);
    await manager.put(`/menus/${lunch.id}`, {
      ...menuBody({
        nameJa: "ランチメニュー",
        nameEn: "Lunch",
        menuType: "lunch",
        displayOrder: 1,
        schedules: WEEKDAYS.map((d) => win(d, "11:00", "15:00")),
        itemIds: ids("Daily lunch set", "Karaage set meal"),
      }),
      version: lunch.version,
    });
    const billAfter = (await cashier.get(`/sessions/${session}/bill`)).body;
    expect(billAfter).toEqual(billBefore);

    // Checkout is never blocked by menu schedules.
    const pay = await cashier.post(
      `/sessions/${session}/checkout/cash`,
      { amountReceivedYen: 2000, expectedTotalYen: billAfter.totalYen },
      idem(),
    );
    expect(pay.status, JSON.stringify(pay.body)).toBe(201);
    expect(pay.body.amountDueYen).toBe(1450);
  });

  it("new items join the all-day menus by default, or exactly the menus chosen", async () => {
    const menu = (await manager.get("/menu")).body;
    const base = {
      categoryId: menu.categories[0].id,
      taxRateId: A.taxRates.standard,
      priceYen: 700,
    };
    const plain = await manager.post("/menu/items", { ...base, nameJa: "おにぎり" });
    expect(plain.status).toBe(201);
    const chosen = await manager.post("/menu/items", {
      ...base,
      nameJa: "ランチカレー",
      menuIds: [menuIds["lunch"]],
    });
    expect(chosen.status).toBe(201);
    const menus = (await menusOf(manager)).menus as { id: string; itemIds: string[] }[];
    const on = (itemId: string) => menus.filter((m) => m.itemIds.includes(itemId)).map((m) => m.id);
    expect(on(plain.body.id)).toEqual([menuIds["allDay"]]);
    expect(on(chosen.body.id)).toEqual([menuIds["lunch"]]);
    const bad = await manager.post("/menu/items", {
      ...base,
      nameJa: "他店",
      menuIds: [(await menusOf(managerB)).menus[0].id],
    });
    expect(bad.status).toBe(422);
  });
});

// ---------------------------------------------------------------- security, concurrency, audit

describe("security, isolation, concurrency and audit", () => {
  it("25. only owners/managers may change menus; customers have no write surface", async () => {
    const target = await menuById(menuIds["dinner"]!);
    const body = { ...menuBody({ nameJa: "乗っ取り" }), version: target.version };
    expect((await cashier.post("/menus", menuBody({ nameJa: "x1" }))).status).toBe(403);
    expect((await waiter.put(`/menus/${target.id}`, body)).status).toBe(403);
    expect(
      (await kitchen.del(`/menus/${target.id}`).send({ version: target.version })).status,
    ).toBe(403);
    const anon = await request(h.app)
      .post("/api/v1/menus")
      .send(menuBody({ nameJa: "x2" }));
    expect(anon.status).toBe(401);
    // Staff without manage rights may still read (the POS needs it).
    expect((await cashier.get("/menus")).status).toBe(200);
    expect((await kitchen.get("/menu/orderable")).status).toBe(200);
  });

  it("24. cross-tenant: another restaurant cannot see, edit or assign this branch's menus or items", async () => {
    const bView = await menusOf(managerB);
    expect(bView.menus.map((m: { id: string }) => m.id)).not.toContain(menuIds["lunch"]);
    const target = await menuById(menuIds["lunch"]!);
    const steal = await managerB.put(`/menus/${target.id}`, {
      ...menuBody({ nameJa: "盗む" }),
      version: target.version,
    });
    expect(steal.status).toBe(404);
    expect(
      (await managerB.del(`/menus/${target.id}`).send({ version: target.version })).status,
    ).toBe(404);
    const foreignItem = await managerB.post(
      "/menus",
      menuBody({ nameJa: "他店の商品", itemIds: [item(A, "Green tea").id] }),
    );
    expect(foreignItem.status).toBe(422);
    expect(foreignItem.body.error.code).toBe("invalid_menu_items");

    // The database itself refuses a cross-tenant assignment, even from code that skipped the checks.
    const bMenu = bView.menus[0].id as string;
    await expect(
      h.asTenant(B.tenantId, (tx) =>
        tx
          .insertInto("menu_item_assignments")
          .values({
            tenant_id: B.tenantId,
            location_id: B.locationId,
            menu_id: bMenu,
            menu_item_id: item(A, "Green tea").id,
          })
          .execute(),
      ),
    ).rejects.toThrow(/foreign key|violates/);
    await expect(
      h.asTenant(B.tenantId, (tx) =>
        tx
          .insertInto("menu_item_assignments")
          .values({
            tenant_id: A.tenantId,
            location_id: A.locationId,
            menu_id: menuIds["lunch"]!,
            menu_item_id: item(A, "Edamame").id,
          })
          .execute(),
      ),
    ).rejects.toThrow(/row-level security/);
    const leaked = await h.asTenant(B.tenantId, (tx) =>
      tx.selectFrom("menus").select("id").where("location_id", "=", A.locationId).execute(),
    );
    expect(leaked).toEqual([]);
    // B's customers never see A's menus.
    const bTable = await request(h.app).get(`/api/v1/public/tables/${B.tables[0]!.qrToken}`);
    expect(JSON.stringify(bTable.body.availability)).not.toContain(menuIds["lunch"]!);
  });

  it("26. concurrent edits of one schedule: exactly one wins, the other gets a version conflict", async () => {
    const dinner = await menuById(menuIds["dinner"]!);
    const save = (c: StaffClient, end: string) =>
      c.put(`/menus/${dinner.id}`, {
        ...menuBody({
          nameJa: "ディナーメニュー",
          nameEn: "Dinner",
          menuType: "dinner",
          displayOrder: 2,
          schedules: EVERY_DAY.map((d) => win(d, "17:00", end)),
          itemIds: ids("Grilled salmon set", "Draft beer (M)", "Green tea", "Shoyu ramen"),
        }),
        version: dinner.version,
      });
    const results = await Promise.all([save(manager, "22:30"), save(owner, "23:00")]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    const loser = results.find((r) => r.status === 409);
    expect(loser?.body.error.code).toBe("version_conflict");
    const winnerEnd = results[0].status === 200 ? "22:30" : "23:00";
    const after = (await menuById(dinner.id)) as unknown as {
      version: number;
      schedules: { endTime: string }[];
    };
    expect(after.version).toBe(dinner.version + 1);
    expect(after.schedules).toHaveLength(7);
    expect(new Set(after.schedules.map((s) => s.endTime))).toEqual(new Set([winnerEnd]));
  });

  it("audits every schedule change and emits a refresh event", async () => {
    const audit = await h.asTenant(A.tenantId, (tx) =>
      tx
        .selectFrom("audit_events")
        .select(["action", "actor_id", "target_id", "metadata"])
        .where("location_id", "=", A.locationId)
        .where("action", "like", "menu.%")
        .orderBy("created_at")
        .execute(),
    );
    const actions = audit.map((a) => a.action);
    expect(actions).toEqual(expect.arrayContaining(["menu.created", "menu.updated"]));
    const lunchCreated = audit.find(
      (a) => a.action === "menu.created" && a.target_id === menuIds["lunch"],
    )!;
    expect(lunchCreated.actor_id).toBe(A.users.manager.id);
    expect(lunchCreated.metadata).toMatchObject({
      after: { nameJa: "ランチメニュー", menuType: "lunch", itemCount: 3 },
    });
    expect((lunchCreated.metadata as { after: { schedule: string[] } }).after.schedule).toContain(
      "Mon 11:00-15:00",
    );
    const updated = audit.find(
      (a) => a.action === "menu.updated" && a.target_id === menuIds["allDay"],
    )!;
    expect(updated.metadata).toHaveProperty("before");
    expect(updated.metadata).toHaveProperty("itemsRemoved");

    const events = await h.relayDb
      .selectFrom("outbox_events")
      .select(["payload"])
      .where("tenant_id", "=", A.tenantId)
      .where("event_type", "=", "menu.availability.changed")
      .execute();
    expect(events.length).toBeGreaterThanOrEqual(5);
    expect(events.map((e) => e.payload)).toContainEqual({
      menuId: menuIds["lunch"],
      change: "created",
    });
  });

  it("deleting a menu removes its schedule and assignments, never items or past orders", async () => {
    const late = await menuById(menuIds["late"]!);
    expect(
      (await manager.del(`/menus/${late.id}`).send({ version: late.version + 5 })).status,
    ).toBe(409);
    expect((await manager.del(`/menus/${late.id}`).send({ version: late.version })).status).toBe(
      204,
    );
    const left = await h.asTenant(A.tenantId, (tx) =>
      Promise.all([
        tx.selectFrom("menu_schedules").select("id").where("menu_id", "=", late.id).execute(),
        tx
          .selectFrom("menu_item_assignments")
          .select("menu_id")
          .where("menu_id", "=", late.id)
          .execute(),
        tx
          .selectFrom("menu_items")
          .select("id")
          .where("id", "=", item(A, "Tempura soba").id)
          .execute(),
        tx
          .selectFrom("order_items")
          .select("id")
          .where("menu_item_id", "=", item(A, "Tempura soba").id)
          .execute(),
      ]),
    );
    expect(left[0]).toEqual([]);
    expect(left[1]).toEqual([]);
    expect(left[2]).toHaveLength(1);
    expect(left[3].length).toBeGreaterThan(0); // the late-night orders from earlier are intact
  });
});

// ---------------------------------------------------------------- migration of existing data

describe("23. migration of existing menus", () => {
  it("backfills one All-Day menu with every item (inactive included) for branches without menus; idempotent", async () => {
    const legacy = await h.fixture({ defaultMenu: false });
    const legacyManager = await loginStaff(h.app, legacy.users.manager.email, TEST_PASSWORD);
    const legacyCashier = await loginStaff(h.app, legacy.users.cashier.email, TEST_PASSWORD);
    // A pre-migration branch: no menus yet, so nothing would be orderable without the backfill.
    expect((await menusOf(legacyManager)).menus).toEqual([]);
    const retired = legacy.menu[3]!.id;
    await h.asTenant(legacy.tenantId, (tx) =>
      tx.updateTable("menu_items").set({ is_active: false }).where("id", "=", retired).execute(),
    );
    const categoriesBefore = (await legacyManager.get("/menu")).body.categories;

    // The statements the migration runs, with FORCE RLS lifted for the backfill and restored afterwards. (During the
    // real migration the new menu tables have no RLS yet; here they already do, so they are lifted as well.)
    const backfill = () =>
      h.migratorDb.transaction().execute(async (tx) => {
        await sql
          .raw(
            `ALTER TABLE app.locations NO FORCE ROW LEVEL SECURITY;
             ALTER TABLE app.menu_items NO FORCE ROW LEVEL SECURITY;
             ALTER TABLE app.menu_categories NO FORCE ROW LEVEL SECURITY;
             ALTER TABLE app.menus NO FORCE ROW LEVEL SECURITY;
             ALTER TABLE app.menu_item_assignments NO FORCE ROW LEVEL SECURITY;`,
          )
          .execute(tx);
        await sql.raw(DEFAULT_MENU_BACKFILL_SQL).execute(tx);
        await sql
          .raw(
            `ALTER TABLE app.locations FORCE ROW LEVEL SECURITY;
             ALTER TABLE app.menu_items FORCE ROW LEVEL SECURITY;
             ALTER TABLE app.menu_categories FORCE ROW LEVEL SECURITY;
             ALTER TABLE app.menus FORCE ROW LEVEL SECURITY;
             ALTER TABLE app.menu_item_assignments FORCE ROW LEVEL SECURITY;`,
          )
          .execute(tx);
      });
    const aBefore = (await menusOf(manager)).menus.length;
    await backfill();
    await backfill(); // idempotent

    const view = await menusOf(legacyManager);
    expect(view.menus).toHaveLength(1);
    expect(view.menus[0]).toMatchObject({
      name: { ja: "終日メニュー", en: "All-Day Menu" },
      menuType: "all_day",
      availabilityMode: "operating_hours",
      isActive: true,
    });
    expect(view.menus[0].itemIds).toEqual(legacy.menu.map((m) => m.id)); // ids + category order kept
    expect(view.menus[0].itemIds).toContain(retired);
    // Branches that already had menus are untouched; categories/items unchanged.
    expect((await menusOf(manager)).menus.length).toBe(aBefore);
    expect((await legacyManager.get("/menu")).body.categories).toEqual(categoriesBefore);

    // Everything active is orderable again at any hour (dine-in), as before the feature existed.
    setClock("2026-12-02T04:00:00");
    const session = (
      await legacyCashier.post(`/tables/${legacy.tables[0]!.id}/sessions`, { guestCount: 1 })
    ).body.session.id;
    const res = await legacyCashier.post(
      `/sessions/${session}/orders`,
      {
        items: legacy.menu
          .filter((m) => m.id !== retired)
          .map((m) => ({ menuItemId: m.id, quantity: 1 })),
      },
      idem(),
    );
    expect(res.status, JSON.stringify(res.body)).toBe(201);
  });
});
