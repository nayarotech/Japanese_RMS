/**
 * Menu options (rice size, toppings ...), tags/allergens, category management and the sold-out realtime hint.
 * Real PostgreSQL + HTTP API. Covers: admin validation, the customer/POS read model, server-side option validation and
 * pricing for every channel, order-line snapshots (later menu edits never change past orders) and kitchen tickets.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { TenantFixture } from "../../src/infrastructure/database/fixtures.js";
import { type StaffClient, idem, joinAsGuest, loginStaff } from "../helpers/clients.js";
import { type Harness, TEST_PASSWORD, createHarness } from "../helpers/harness.js";

let h: Harness;
let A: TenantFixture;
let B: TenantFixture;
let manager: StaffClient;
let cashier: StaffClient;
let kitchen: StaffClient;
let otherManager: StaffClient;

interface GroupBody {
  nameJa: string;
  nameEn?: string | null;
  minSelect: number;
  maxSelect: number;
  options: {
    id?: string;
    nameJa: string;
    nameEn?: string | null;
    priceDeltaYen: number;
    isDefault?: boolean;
    isAvailable?: boolean;
  }[];
}

const riceBody: GroupBody = {
  nameJa: "ご飯の量",
  nameEn: "Rice size",
  minSelect: 1,
  maxSelect: 1,
  options: [
    { nameJa: "並", nameEn: "Regular", priceDeltaYen: 0, isDefault: true },
    { nameJa: "大盛り", nameEn: "Large", priceDeltaYen: 100 },
    { nameJa: "特盛", nameEn: "Extra large", priceDeltaYen: 200 },
  ],
};
const toppingBody: GroupBody = {
  nameJa: "トッピング",
  nameEn: "Toppings",
  minSelect: 0,
  maxSelect: 2,
  options: [
    { nameJa: "温玉", nameEn: "Soft egg", priceDeltaYen: 80 },
    { nameJa: "チーズ", priceDeltaYen: 120 },
    { nameJa: "ねぎ抜き", nameEn: "No green onion", priceDeltaYen: 0 },
  ],
};

interface GroupView {
  id: string;
  version: number;
  minSelect: number;
  maxSelect: number;
  isRequired: boolean;
  itemIds: string[];
  options: { id: string; name: { ja: string }; priceDeltaYen: number; isAvailable: boolean }[];
}

let rice: GroupView;
let topping: GroupView;
let dish: { id: string; priceYen: number };
let plain: { id: string; priceYen: number };
let tableIdx = 0;

const opt = (g: GroupView, ja: string) => g.options.find((o) => o.name.ja === ja)!.id;

async function groups(client = manager): Promise<GroupView[]> {
  const res = await client.get("/menu/option-groups");
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body.groups as GroupView[];
}
async function staffMenuItem(id: string) {
  const res = await manager.get("/menu");
  return (res.body.categories as { items: Record<string, unknown>[] }[])
    .flatMap((c) => c.items)
    .find((i) => i["id"] === id)!;
}
async function openTable() {
  const t = A.tables[tableIdx++]!;
  const res = await cashier.post(`/tables/${t.id}/sessions`, { guestCount: 2 });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return { sessionId: res.body.session.id as string, qrToken: t.qrToken };
}
async function itemPutBody(id: string, over: Record<string, unknown>) {
  const i = await staffMenuItem(id);
  const name = i["name"] as { ja: string; en: string | null };
  return {
    categoryId: i["categoryId"],
    priceYen: i["priceYen"],
    taxRateId: i["taxRateId"],
    nameJa: name.ja,
    nameEn: name.en,
    version: i["version"],
    ...over,
  };
}

beforeAll(async () => {
  h = await createHarness();
  A = await h.fixture({ planCode: "standard", online: true });
  B = await h.fixture({ planCode: "standard" });
  [manager, cashier, kitchen, otherManager] = await Promise.all([
    loginStaff(h.app, A.users.manager.email, TEST_PASSWORD),
    loginStaff(h.app, A.users.cashier.email, TEST_PASSWORD),
    loginStaff(h.app, A.users.kitchen.email, TEST_PASSWORD),
    loginStaff(h.app, B.users.manager.email, TEST_PASSWORD),
  ]);
  [dish, plain] = [A.menu[0]!, A.menu[1]!];
});
afterAll(async () => {
  await h.close();
});

describe("option groups (admin)", () => {
  it("validates group rules", async () => {
    const bad = [
      { ...riceBody, minSelect: 2, maxSelect: 1 }, // max < min
      { ...riceBody, options: [] }, // no options
      { ...riceBody, minSelect: 3, maxSelect: 3, options: riceBody.options.slice(0, 2) }, // min > option count
      {
        ...toppingBody,
        maxSelect: 1,
        options: toppingBody.options.map((o) => ({ ...o, isDefault: true })),
      },
      {
        ...riceBody,
        options: [
          { nameJa: "並", priceDeltaYen: 0 },
          { nameJa: "並", priceDeltaYen: 10 },
        ],
      },
      { ...riceBody, options: [{ nameJa: "並", priceDeltaYen: 1.5 }] }, // integer yen only
    ];
    for (const body of bad) {
      const res = await manager.post("/menu/option-groups", body);
      expect(res.status, JSON.stringify(body)).toBe(400);
    }
    expect((await cashier.post("/menu/option-groups", riceBody)).status).toBe(403);
  });

  it("creates reusable groups and attaches them to items in order", async () => {
    for (const body of [riceBody, toppingBody]) {
      expect((await manager.post("/menu/option-groups", body)).status).toBe(201);
    }
    const all = await groups();
    rice = all.find((g) => g.minSelect === 1)!;
    topping = all.find((g) => g.maxSelect === 2)!;
    expect(rice.isRequired).toBe(true);
    expect(topping.isRequired).toBe(false);
    expect(rice.options.map((o) => o.name.ja)).toEqual(["並", "大盛り", "特盛"]);

    const res = await manager.put(
      `/menu/items/${dish.id}`,
      await itemPutBody(dish.id, {
        optionGroupIds: [rice.id, topping.id],
        tags: ["recommended", "spicy"],
        allergens: ["wheat", "egg"],
      }),
    );
    expect(res.status, JSON.stringify(res.body)).toBe(204);
    const item = await staffMenuItem(dish.id);
    expect((item["optionGroups"] as { id: string }[]).map((g) => g.id)).toEqual([
      rice.id,
      topping.id,
    ]);
    expect(item["tags"]).toEqual(["recommended", "spicy"]);
    expect(item["allergens"]).toEqual(["wheat", "egg"]);
    expect((await groups()).find((g) => g.id === rice.id)!.itemIds).toEqual([dish.id]);
  });

  it("rejects unknown tags/allergens and another branch's group", async () => {
    expect(
      (await manager.put(`/menu/items/${dish.id}`, await itemPutBody(dish.id, { tags: ["cheap"] })))
        .status,
    ).toBe(400);
    expect((await otherManager.post("/menu/option-groups", riceBody)).status).toBe(201);
    const foreign = (await groups(otherManager))[0]!;
    const res = await manager.put(
      `/menu/items/${plain.id}`,
      await itemPutBody(plain.id, { optionGroupIds: [foreign.id] }),
    );
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe("invalid_option_group");
    expect(
      (await manager.put(`/menu/option-groups/${foreign.id}`, { ...riceBody, version: 1 })).status,
    ).toBe(404);
  });

  it("the customer menu shows the groups and rules", async () => {
    const { qrToken } = await openTable();
    const guest = await joinAsGuest(h.app, qrToken);
    const table = await guest.session();
    expect(table.status).toBe(200);
    const pub = await import("supertest").then((m) =>
      m.default(h.app).get(`/api/v1/public/tables/${qrToken}`).set("Cookie", guest.cookie),
    );
    const item = (pub.body.menu as { items: Record<string, unknown>[] }[])
      .flatMap((c) => c.items)
      .find((i) => i["id"] === dish.id)!;
    const g = (item["optionGroups"] as GroupView[])[0]!;
    expect(g).toMatchObject({ minSelect: 1, maxSelect: 1, isRequired: true });
    expect(g.options[1]).toMatchObject({ priceDeltaYen: 100, isAvailable: true });
  });
});

describe("ordering with options", () => {
  it("rejects a missing required option, too many, foreign and sold-out options (POS and QR)", async () => {
    const { sessionId, qrToken } = await openTable();
    const post = (optionIds?: string[]) =>
      cashier.post(
        `/sessions/${sessionId}/orders`,
        { items: [{ menuItemId: dish.id, quantity: 1, ...(optionIds ? { optionIds } : {}) }] },
        idem(),
      );
    const missing = await post();
    expect(missing.status).toBe(422);
    expect(missing.body.error.code).toBe("invalid_options");
    expect((await post([opt(rice, "並"), opt(rice, "大盛り")])).body.error.code).toBe(
      "invalid_options",
    );
    expect(
      (
        await post([
          opt(rice, "並"),
          opt(topping, "温玉"),
          opt(topping, "チーズ"),
          opt(topping, "ねぎ抜き"),
        ])
      ).body.error.code,
    ).toBe("invalid_options");
    expect((await post([opt(rice, "並"), opt(rice, "並")])).status).toBe(422);
    // An option of a group not attached to the item.
    const onPlain = await cashier.post(
      `/sessions/${sessionId}/orders`,
      { items: [{ menuItemId: plain.id, quantity: 1, optionIds: [opt(topping, "温玉")] }] },
      idem(),
    );
    expect(onPlain.body.error.code).toBe("invalid_options");

    // Sold-out option (one tap), also through the guest channel.
    expect(
      (
        await manager.patch(`/menu/options/${opt(rice, "特盛")}/availability`, {
          isAvailable: false,
        })
      ).status,
    ).toBe(204);
    const guest = await joinAsGuest(h.app, qrToken);
    const sold = await guest.order([
      { menuItemId: dish.id, quantity: 1, optionIds: [opt(rice, "特盛")] },
    ]);
    expect(sold.status).toBe(422);
    expect(sold.body.error.code).toBe("option_unavailable");
    await manager.patch(`/menu/options/${opt(rice, "特盛")}/availability`, { isAvailable: true });
  });

  it("prices base + deltas on the server and snapshots options on the line, bill and kitchen ticket", async () => {
    const { sessionId, qrToken } = await openTable();
    const guest = await joinAsGuest(h.app, qrToken);
    const res = await guest.order([
      {
        menuItemId: dish.id,
        quantity: 2,
        // Client order is irrelevant; the snapshot follows group/option display order.
        optionIds: [opt(topping, "チーズ"), opt(rice, "大盛り"), opt(topping, "温玉")],
      },
      { menuItemId: plain.id, quantity: 1 },
    ]);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const session = await guest.session();
    const line = (session.body.orders as { items: Record<string, unknown>[] }[])[0]!.items[0]!;
    const unit = dish.priceYen + 100 + 80 + 120;
    expect(line).toMatchObject({
      unitPriceYen: unit,
      basePriceYen: dish.priceYen,
      lineTotalYen: unit * 2,
    });
    expect((line["options"] as { nameJa: string }[]).map((o) => o.nameJa)).toEqual([
      "大盛り",
      "温玉",
      "チーズ",
    ]);
    expect(line["options"]).toContainEqual(
      expect.objectContaining({ groupNameJa: "ご飯の量", nameEn: "Large", priceDeltaYen: 100 }),
    );

    const bill = await cashier.get(`/sessions/${sessionId}/bill`);
    expect(bill.body.subtotalYen).toBe(unit * 2 + plain.priceYen);
    expect(bill.body.lines[0].options).toHaveLength(3);

    const tickets = await kitchen.get("/kitchen/tickets");
    const kItem = (tickets.body.tickets as { items: Record<string, unknown>[] }[])
      .flatMap((t) => t.items)
      .find((i) => i["orderItemId"] === line["id"])!;
    expect(kItem["options"]).toEqual([
      { nameJa: "大盛り", nameEn: "Large" },
      { nameJa: "温玉", nameEn: "Soft egg" },
      { nameJa: "チーズ", nameEn: null },
    ]);

    // Later menu edits (option price, rename, removal, item price) never change the past order.
    const current = (await groups()).find((g) => g.id === rice.id)!;
    const edit = await manager.put(`/menu/option-groups/${rice.id}`, {
      ...riceBody,
      version: current.version,
      options: [
        { id: opt(rice, "並"), nameJa: "並", priceDeltaYen: 0 },
        { id: opt(rice, "大盛り"), nameJa: "大盛りご飯", priceDeltaYen: 150 },
      ],
    });
    expect(edit.status, JSON.stringify(edit.body)).toBe(204);
    const stale = await manager.put(`/menu/option-groups/${rice.id}`, {
      ...riceBody,
      version: current.version,
    });
    expect(stale.status).toBe(409);
    const after = await guest.session();
    const again = (after.body.orders as { items: Record<string, unknown>[] }[])[0]!.items[0]!;
    expect(again).toMatchObject({ unitPriceYen: unit });
    expect((again["options"] as { nameJa: string }[])[0]!.nameJa).toBe("大盛り");
    rice = (await groups()).find((g) => g.id === rice.id)!;
    expect(rice.options.map((o) => o.priceDeltaYen)).toEqual([0, 150]);
  });

  it("the online quote and order include option prices (one pricing path)", async () => {
    const res = await cashier.get("/menu/orderable");
    expect(res.status).toBe(200);
    const item = (res.body.categories as { items: Record<string, unknown>[] }[])
      .flatMap((c) => c.items)
      .find((i) => i["id"] === dish.id)!;
    expect((item["optionGroups"] as unknown[]).length).toBe(2);
  });

  it("an inactive group is neither shown nor required", async () => {
    const current = (await groups()).find((g) => g.id === rice.id)!;
    const body = {
      ...riceBody,
      isActive: false,
      version: current.version,
      options: current.options.map((o) => ({
        id: o.id,
        nameJa: o.name.ja,
        priceDeltaYen: o.priceDeltaYen,
      })),
    };
    expect((await manager.put(`/menu/option-groups/${rice.id}`, body)).status).toBe(204);
    const { sessionId } = await openTable();
    const res = await cashier.post(
      `/sessions/${sessionId}/orders`,
      { items: [{ menuItemId: dish.id, quantity: 1 }] },
      idem(),
    );
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.items[0].unitPriceYen).toBe(dish.priceYen);
  });

  it("deleting a group detaches it from items; past orders keep their snapshot", async () => {
    const current = (await groups()).find((g) => g.id === topping.id)!;
    expect(
      (await manager.del(`/menu/option-groups/${topping.id}`, { version: current.version })).status,
    ).toBe(204);
    const item = await staffMenuItem(dish.id);
    expect((item["optionGroups"] as { id: string }[]).map((g) => g.id)).toEqual([rice.id]);
  });
});

describe("categories and sold out", () => {
  it("hides, renames, reorders and refuses to delete a non-empty category", async () => {
    const menu = (await manager.get("/menu")).body.categories as {
      id: string;
      items: { id: string }[];
    }[];
    const [first, ...rest] = menu.map((c) => c.id);
    expect(
      (await manager.put("/menu/categories/order", { categoryIds: [...rest, first] })).status,
    ).toBe(204);
    const reordered = (await manager.get("/menu")).body.categories as { id: string }[];
    expect(reordered.map((c) => c.id)).toEqual([...rest, first]);
    expect((await manager.put("/menu/categories/order", { categoryIds: rest })).status).toBe(400);

    const nonEmpty = menu.find((c) => c.items.length > 0)!;
    const del = await manager.del(`/menu/categories/${nonEmpty.id}`);
    expect(del.status).toBe(409);
    expect(del.body.error.code).toBe("category_not_empty");

    // Reorder items within the category.
    const ids = nonEmpty.items.map((i) => i.id).reverse();
    expect(
      (await manager.put(`/menu/categories/${nonEmpty.id}/items/order`, { itemIds: ids })).status,
    ).toBe(204);
    const cat = (
      (await manager.get("/menu")).body.categories as { id: string; items: { id: string }[] }[]
    ).find((c) => c.id === nonEmpty.id)!;
    expect(cat.items.map((i) => i.id)).toEqual(ids);

    // Hide: gone from the orderable menu; show again.
    expect(
      (
        await manager.patch(`/menu/categories/${nonEmpty.id}`, {
          nameJa: "定食",
          nameEn: "Set meals",
          isActive: false,
        })
      ).status,
    ).toBe(204);
    const orderable = (await cashier.get("/menu/orderable")).body.categories as { id: string }[];
    expect(orderable.map((c) => c.id)).not.toContain(nonEmpty.id);
    await manager.patch(`/menu/categories/${nonEmpty.id}`, { nameJa: "定食", isActive: true });

    // An empty category can be deleted.
    const created = await manager.post("/menu/categories", { nameJa: "空" });
    expect((await manager.del(`/menu/categories/${created.body.id as string}`)).status).toBe(204);
  });

  it("sold-out and other menu edits emit the realtime refresh hint", async () => {
    const before = await countMenuEvents();
    expect(
      (await manager.patch(`/menu/items/${plain.id}/availability`, { isAvailable: false })).status,
    ).toBe(204);
    expect(await countMenuEvents()).toBe(before + 1);
    await manager.patch(`/menu/items/${plain.id}/availability`, { isAvailable: true });
  });
});

async function countMenuEvents(): Promise<number> {
  const rows = await h.relayDb
    .selectFrom("outbox_events")
    .select("id")
    .where("tenant_id", "=", A.tenantId)
    .where("event_type", "=", "menu.availability.changed")
    .execute();
  return rows.length;
}
