/** Settings → demo data: adds a full demo menu, options, lunch menu, plans and tables to the branch, once. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { TenantFixture } from "../../src/infrastructure/database/fixtures.js";
import { type StaffClient, joinAsGuest, loginStaff } from "../helpers/clients.js";
import { type Harness, TEST_PASSWORD, createHarness } from "../helpers/harness.js";

let h: Harness;
let A: TenantFixture;
let owner: StaffClient;
let cashier: StaffClient;

beforeAll(async () => {
  h = await createHarness();
  A = await h.fixture({ planCode: "standard" });
  [owner, cashier] = await Promise.all([
    loginStaff(h.app, A.users.owner.email, TEST_PASSWORD),
    loginStaff(h.app, A.users.cashier.email, TEST_PASSWORD),
  ]);
});
afterAll(async () => {
  await h.close();
});

describe("demo data", () => {
  it("is for managers only, seeds once, and the result is orderable", async () => {
    expect((await cashier.post("/settings/demo-data", {})).status).toBe(403);

    const res = await owner.post("/settings/demo-data", {});
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body).toMatchObject({ plans: 2, optionGroups: 7, photos: 30 });
    expect(res.body.items).toBeGreaterThan(25);

    // A second press never duplicates the menu; it only completes missing photos (none here).
    const again = await owner.post("/settings/demo-data", {});
    expect(again.status).toBe(200);
    expect(again.body).toEqual({ alreadyPresent: true, photos: 0 });

    const menu = await owner.get("/menu");
    const items = (
      menu.body.categories as { items: { code: string | null; optionGroups: unknown[] }[] }[]
    ).flatMap((c) => c.items);
    const demo = items.filter((i) => i.code?.startsWith("DEMO-"));
    expect(demo.length).toBe(res.body.items);
    expect(demo.some((i) => i.optionGroups.length > 0)).toBe(true);
    // Every demo dish got its photo through the normal photo pipeline (WebP main + thumbnail).
    const withPhoto = (
      menu.body.categories as { items: { code: string | null; image: unknown }[] }[]
    )
      .flatMap((c) => c.items)
      .filter((i) => i.code?.startsWith("DEMO-") && i.image !== null);
    expect(withPhoto.length).toBe(30);

    const plans = await owner.get("/menu/plans");
    expect((plans.body.plans as { itemIds: string[] }[]).every((p) => p.itemIds.length > 0)).toBe(
      true,
    );

    // A guest can see and order a demo dish without options (Edamame).
    const t = A.tables[0]!;
    const open = await cashier.post(`/tables/${t.id}/sessions`, { guestCount: 2 });
    expect(open.status).toBe(201);
    const guest = await joinAsGuest(h.app, t.qrToken);
    const staffMenu = await owner.get("/menu/orderable");
    const edamame = (
      staffMenu.body.categories as { items: { id: string; name: { ja: string } }[] }[]
    )
      .flatMap((c) => c.items)
      .find((i) => i.name.ja === "枝豆");
    expect(edamame).toBeDefined();
    const order = await guest.order([{ menuItemId: edamame!.id, quantity: 1 }]);
    expect(order.status, JSON.stringify(order.body)).toBe(201);
  });

  it("fresh start clears the menu (archiving what history needs) and seeds again", async () => {
    // The table opened above is still seated: the menu must not change under it.
    const blocked = await owner.post("/settings/demo-data", { mode: "fresh" });
    expect(blocked.status).toBe(409);
    expect(blocked.body.error.code).toBe("open_tables");
    const closed = await h.asTenant(A.tenantId, (tx) =>
      tx
        .updateTable("table_sessions")
        .set({ status: "closed", closed_at: new Date() })
        .where("status", "!=", "closed")
        .executeTakeFirst(),
    );
    expect(Number(closed.numUpdatedRows)).toBeGreaterThan(0);

    // A never-ordered dish of the restaurant's own, without a photo: removed outright.
    const before = await owner.get("/menu");
    const firstCat = before.body.categories[0] as { id: string; items: { taxRateId: string }[] };
    await h.asTenant(A.tenantId, (tx) =>
      tx
        .insertInto("menu_items")
        .values({
          tenant_id: A.tenantId,
          location_id: A.locationId,
          category_id: firstCat.id,
          code: "OWN-1",
          price_yen: 500,
          tax_rate_id: firstCat.items[0]!.taxRateId,
        })
        .execute(),
    );

    const res = await owner.post("/settings/demo-data", { mode: "fresh" });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    // Every dish is accounted for: demo dishes have photo records (and 枝豆 is on an order), so they are archived;
    // the fixture's never-ordered dishes and OWN-1 are deleted.
    const beforeCount =
      (before.body.categories as { items: unknown[] }[]).flatMap((c) => c.items).length + 1;
    const { deletedItems, archivedItems } = res.body.reset as {
      deletedItems: number;
      archivedItems: number;
    };
    expect(deletedItems + archivedItems).toBe(beforeCount);
    expect(archivedItems).toBeGreaterThanOrEqual(30);
    expect(res.body).toMatchObject({ plans: 2, optionGroups: 7, photos: 30, menus: 2 });

    const menu = await owner.get("/menu");
    const cats = menu.body.categories as {
      isActive: boolean;
      name: { ja: string };
      items: { code: string | null; isActive: boolean; image: unknown }[];
    }[];
    const active = cats.filter((c) => c.isActive).flatMap((c) => c.items);
    expect(active.every((i) => i.code?.startsWith("DEMO-"))).toBe(true);
    expect(active.filter((i) => i.image !== null).length).toBe(30);
    const archive = cats.filter((c) => !c.isActive);
    expect(archive.map((c) => c.name.ja)).toEqual(["過去のメニュー"]);
    expect(archive[0]!.items).toHaveLength(archivedItems);
    expect(archive[0]!.items.every((i) => !i.isActive && i.code === null)).toBe(true);
    expect(cats.flatMap((c) => c.items).some((i) => i.code === "OWN-1")).toBe(false);

    const plans = (await owner.get("/menu/plans")).body.plans as { isActive: boolean }[];
    expect(plans).toHaveLength(2);
    expect(plans.every((p) => p.isActive)).toBe(true);
  });
});
