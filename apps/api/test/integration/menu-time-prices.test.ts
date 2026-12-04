/**
 * Time-of-day pricing: an item's price on a menu (menu_item_assignments.price_yen) is what the server charges while
 * that menu is served. Example from the restaurant: breakfast dishes ordered during lunch cost a little more, a
 * dinner dish costs the same all day unless a price is set. Real PostgreSQL + HTTP API, injected Tokyo clock.
 */
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { TenantFixture } from "../../src/infrastructure/database/fixtures.js";
import { type StaffClient, idem, joinAsGuest, loginStaff } from "../helpers/clients.js";
import { type Harness, TEST_PASSWORD, createHarness } from "../helpers/harness.js";

const jst = (local: string) => new Date(`${local}+09:00`);
let now = jst("2026-11-30T08:00:00");
const setClock = (local: string) => {
  now = jst(local);
};

let h: Harness;
let A: TenantFixture;
let manager: StaffClient;
let cashier: StaffClient;

const EVERY_DAY = [0, 1, 2, 3, 4, 5, 6];
const windows = (start: string, end: string) =>
  EVERY_DAY.map((dayOfWeek) => ({ dayOfWeek, startTime: start, endTime: end, isActive: true }));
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

/** "Breakfast" dish = fixture item 0, "dinner" dish = item 1, a drink on every menu = item 2. */
let breakfastDish: { id: string; priceYen: number };
let dinnerDish: { id: string; priceYen: number };
let drink: { id: string; priceYen: number };
const menuIds: Record<string, string> = {};

let tableIdx = 0;
async function openTable() {
  const t = A.tables[tableIdx++]!;
  const res = await cashier.post(`/tables/${t.id}/sessions`, { guestCount: 2 });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.session.id as string;
}
async function charged(itemIds: string[]) {
  const res = await cashier.post(
    `/sessions/${await openTable()}/orders`,
    { items: itemIds.map((menuItemId) => ({ menuItemId, quantity: 1 })) },
    idem(),
  );
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return Object.fromEntries(
    (res.body.items as { menuItemId: string; unitPriceYen: number }[]).map((l) => [
      l.menuItemId,
      l.unitPriceYen,
    ]),
  );
}
async function shownPrices() {
  const res = await cashier.get("/menu/orderable");
  expect(res.status).toBe(200);
  return Object.fromEntries(
    (res.body.categories as { items: { id: string; priceYen: number }[] }[]).flatMap((c) =>
      c.items.map((i) => [i.id, i.priceYen]),
    ),
  );
}

beforeAll(async () => {
  h = await createHarness({ clock: () => now });
  A = await h.fixture({ planCode: "standard", online: true });
  [manager, cashier] = await Promise.all([
    loginStaff(h.app, A.users.manager.email, TEST_PASSWORD),
    loginStaff(h.app, A.users.cashier.email, TEST_PASSWORD),
  ]);
  [breakfastDish, dinnerDish, drink] = [A.menu[0]!, A.menu[1]!, A.menu[2]!];

  // Replace the default All-Day menu (which would make every item available at its normal price all day).
  const existing = (await manager.get("/menus")).body.menus as { id: string; version: number }[];
  for (const m of existing) await manager.del(`/menus/${m.id}`, { version: m.version });

  const create = async (key: string, body: Record<string, unknown>) => {
    const res = await manager.post("/menus", menuBody(body));
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    menuIds[key] = res.body.id;
  };
  await create("breakfast", {
    nameJa: "朝食",
    menuType: "breakfast",
    schedules: windows("07:00", "11:00"),
    itemIds: [breakfastDish.id, drink.id],
  });
  await create("lunch", {
    nameJa: "ランチ",
    menuType: "lunch",
    schedules: windows("11:00", "17:00"),
    itemIds: [breakfastDish.id, dinnerDish.id, drink.id],
    // Breakfast dish at lunch: +¥100. The dinner dish at lunch: cheaper. The drink: normal price (null).
    itemPrices: {
      [breakfastDish.id]: breakfastDish.priceYen + 100,
      [dinnerDish.id]: dinnerDish.priceYen - 50,
      [drink.id]: null,
    },
  });
  await create("dinner", {
    nameJa: "ディナー",
    menuType: "dinner",
    schedules: windows("17:00", "22:00"),
    itemIds: [dinnerDish.id, drink.id],
  });
});
afterAll(async () => h.close());

describe("time-of-day pricing", () => {
  it("admin view returns each menu's own prices (only the ones that differ)", async () => {
    const menus = (await manager.get("/menus")).body.menus as {
      id: string;
      menuType: string;
      itemPrices: Record<string, number>;
    }[];
    const lunch = menus.find((m) => m.id === menuIds["lunch"])!;
    expect(lunch.menuType).toBe("lunch");
    expect(lunch.itemPrices).toEqual({
      [breakfastDish.id]: breakfastDish.priceYen + 100,
      [dinnerDish.id]: dinnerDish.priceYen - 50,
    });
    expect(menus.find((m) => m.id === menuIds["breakfast"])!.itemPrices).toEqual({});
  });

  it("breakfast time: normal price; lunch time: the lunch price is shown and charged", async () => {
    setClock("2026-11-30T08:00:00");
    expect((await shownPrices())[breakfastDish.id]).toBe(breakfastDish.priceYen);
    expect(await charged([breakfastDish.id, drink.id])).toEqual({
      [breakfastDish.id]: breakfastDish.priceYen,
      [drink.id]: drink.priceYen,
    });

    setClock("2026-11-30T12:00:00");
    const shown = await shownPrices();
    expect(shown[breakfastDish.id]).toBe(breakfastDish.priceYen + 100);
    expect(shown[dinnerDish.id]).toBe(dinnerDish.priceYen - 50);
    expect(await charged([breakfastDish.id, dinnerDish.id, drink.id])).toEqual({
      [breakfastDish.id]: breakfastDish.priceYen + 100,
      [dinnerDish.id]: dinnerDish.priceYen - 50,
      [drink.id]: drink.priceYen,
    });
  });

  it("dinner time: the dinner dish is back at its normal price", async () => {
    setClock("2026-11-30T19:00:00");
    expect(await charged([dinnerDish.id])).toEqual({ [dinnerDish.id]: dinnerDish.priceYen });
  });

  it("table QR guests see and pay the same time-based price", async () => {
    setClock("2026-11-30T12:00:00");
    const qr = A.tables[tableIdx++]!.qrToken;
    const guest = await joinAsGuest(h.app, qr);
    const pub = await request(h.app).get(`/api/v1/public/tables/${qr}`).set("Cookie", guest.cookie);
    const shown = (pub.body.menu as { items: { id: string; priceYen: number }[] }[])
      .flatMap((c) => c.items)
      .find((i) => i.id === breakfastDish.id);
    expect(shown?.priceYen).toBe(breakfastDish.priceYen + 100);
    const res = await guest.order([{ menuItemId: breakfastDish.id, quantity: 2 }]);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
  });

  it("overlapping menus charge the lowest price; prices for items not on the menu are refused", async () => {
    // An extra all-day-style menu with the breakfast dish at normal price overlaps lunch.
    const res = await manager.post(
      "/menus",
      menuBody({
        nameJa: "終日",
        menuType: "all_day",
        availabilityMode: "operating_hours",
        itemIds: [breakfastDish.id],
      }),
    );
    expect(res.status).toBe(201);
    setClock("2026-11-30T12:00:00");
    expect((await charged([breakfastDish.id]))[breakfastDish.id]).toBe(breakfastDish.priceYen);

    const stray = await manager.post(
      "/menus",
      menuBody({
        nameJa: "別メニュー",
        itemIds: [drink.id],
        itemPrices: { [dinnerDish.id]: 999 },
      }),
    );
    expect(stray.status).toBe(400);
    const negative = await manager.post(
      "/menus",
      menuBody({ nameJa: "負", itemIds: [drink.id], itemPrices: { [drink.id]: -1 } }),
    );
    expect(negative.status).toBe(400);
  });
});
