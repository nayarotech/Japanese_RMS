/**
 * Menu items: dine-in-only dishes (hidden online, refused on takeout/delivery) and real deletion (history-safe).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { TenantFixture } from "../../src/infrastructure/database/fixtures.js";
import { type StaffClient, joinAsGuest, loginStaff } from "../helpers/clients.js";
import { type Harness, TEST_PASSWORD, createHarness } from "../helpers/harness.js";
import { storefront } from "../helpers/online.js";

let h: Harness;
let S: TenantFixture;
let owner: StaffClient;
let cashier: StaffClient;

interface AdminItem {
  id: string;
  version: number;
  categoryId: string;
  code: string | null;
  priceYen: number;
  taxRateId: string;
  takeoutTaxRateId: string | null;
  takeoutAvailable: boolean;
  name: { ja: string; en: string | null };
}

async function adminItem(id: string): Promise<AdminItem | undefined> {
  const menu = await owner.get("/menu");
  return (menu.body.categories as { items: AdminItem[] }[])
    .flatMap((c) => c.items)
    .find((i) => i.id === id);
}

const storeItemIds = async (shop: ReturnType<typeof storefront>) =>
  ((await shop.store()).body.menu as { items: { id: string }[] }[]).flatMap((c) =>
    c.items.map((i) => i.id),
  );

beforeAll(async () => {
  h = await createHarness();
  S = await h.fixture({ planCode: "standard", online: true });
  [owner, cashier] = await Promise.all([
    loginStaff(h.app, S.users.owner.email, TEST_PASSWORD),
    loginStaff(h.app, S.users.cashier.email, TEST_PASSWORD),
  ]);
});
afterAll(async () => h.close());

describe("dine-in only items", () => {
  it("are hidden from the storefront and refused online, but orderable at the table", async () => {
    const shop = storefront(h.app, S.storeToken!);
    const target = S.menu[0]!;
    expect(await storeItemIds(shop)).toContain(target.id);

    const item = (await adminItem(target.id))!;
    expect(item.takeoutAvailable).toBe(true);
    const put = await owner.put(`/menu/items/${item.id}`, {
      categoryId: item.categoryId,
      code: item.code,
      priceYen: item.priceYen,
      taxRateId: item.taxRateId,
      takeoutTaxRateId: item.takeoutTaxRateId,
      takeoutAvailable: false,
      nameJa: item.name.ja,
      nameEn: item.name.en,
      version: item.version,
    });
    expect(put.status, JSON.stringify(put.body)).toBe(204);
    expect((await adminItem(target.id))!.takeoutAvailable).toBe(false);

    expect(await storeItemIds(shop)).not.toContain(target.id);
    const quote = await shop.quote({
      fulfillmentType: "pickup",
      items: [{ menuItemId: target.id, quantity: 1 }],
      address: null,
    });
    expect(quote.status).toBe(422);
    expect(quote.body.error.code).toBe("item_not_for_takeout");

    // Still a normal dish at the table.
    const t = S.tables[0]!;
    expect((await cashier.post(`/tables/${t.id}/sessions`, { guestCount: 1 })).status).toBe(201);
    const guest = await joinAsGuest(h.app, t.qrToken);
    const order = await guest.order([{ menuItemId: target.id, quantity: 1 }]);
    expect(order.status, JSON.stringify(order.body)).toBe(201);
  });
});

describe("deleting a menu item", () => {
  it("removes a never-ordered dish outright", async () => {
    const target = S.menu[1]!;
    const item = (await adminItem(target.id))!;
    expect((await cashier.del(`/menu/items/${item.id}`, { version: item.version })).status).toBe(
      403,
    );
    const stale = await owner.del(`/menu/items/${item.id}`, { version: item.version + 5 });
    expect(stale.status).toBe(409);
    const del = await owner.del(`/menu/items/${item.id}`, { version: item.version });
    expect(del.status, JSON.stringify(del.body)).toBe(200);
    expect(del.body).toEqual({ outcome: "removed" });
    expect(await adminItem(target.id)).toBeUndefined();
    const row = await h.asTenant(S.tenantId, (tx) =>
      tx.selectFrom("menu_items").select("id").where("id", "=", target.id).executeTakeFirst(),
    );
    expect(row).toBeUndefined();
    // Deleting it again: gone.
    expect((await owner.del(`/menu/items/${item.id}`, { version: item.version })).status).toBe(404);
  });

  it("keeps an ordered dish only for history: gone from every screen, the past order intact", async () => {
    const target = S.menu[0]!; // ordered at the table above
    const item = (await adminItem(target.id))!;
    const del = await owner.del(`/menu/items/${item.id}`, { version: item.version });
    expect(del.status, JSON.stringify(del.body)).toBe(200);
    expect(del.body).toEqual({ outcome: "kept_for_history" });

    expect(await adminItem(target.id)).toBeUndefined();
    const orderable = await owner.get("/menu/orderable");
    const ids = (orderable.body.categories as { items: { id: string }[] }[]).flatMap((c) =>
      c.items.map((i) => i.id),
    );
    expect(ids).not.toContain(target.id);

    // The table's earlier order still shows the dish.
    const t = S.tables[0]!;
    const guest = await joinAsGuest(h.app, t.qrToken);
    const again = await guest.order([{ menuItemId: target.id, quantity: 1 }]);
    expect(again.status).toBe(422);
    expect(again.body.error.code).toBe("item_not_found");
    const floor = await cashier.get("/floor/tables");
    const session = (floor.body.tables as { id: string; session: { id: string } | null }[]).find(
      (x) => x.id === t.id,
    )!.session!;
    const detail = await cashier.get(`/sessions/${session.id}`);
    expect(JSON.stringify(detail.body)).toContain(target.nameEn);
  });

  it("a category whose only dishes were deleted can then be deleted", async () => {
    const menu = await owner.get("/menu");
    const cat = (menu.body.categories as { id: string; items: AdminItem[] }[]).find(
      (c) => c.items.length > 0,
    )!;
    for (const i of cat.items) {
      const del = await owner.del(`/menu/items/${i.id}`, { version: i.version });
      expect(del.status, JSON.stringify(del.body)).toBe(200);
    }
    const res = await owner.del(`/menu/categories/${cat.id}`, {});
    expect(res.status, JSON.stringify(res.body)).toBe(204);
    const after = await owner.get("/menu");
    expect((after.body.categories as { id: string }[]).some((c) => c.id === cat.id)).toBe(false);
  });
});
