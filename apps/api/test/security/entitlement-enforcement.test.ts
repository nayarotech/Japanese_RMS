/**
 * Entitlement gating of dine-in mutations (audit A-20 / S-M2). Policy already established in
 * modules/entitlements: a `suspended` (or otherwise inactive) subscription disables gated features, fail closed.
 *
 * Before Phase 1 several dine-in writes skipped the check that their sibling routes already performed (order-item
 * edit/void, request bill, reopen, session view, table admin list/QR, menu item update, sold-out toggle, photo
 * uploads). They now require the same feature key as their siblings. Actions that only REDUCE access or are the
 * restaurant's records stay available while suspended: revoking guest devices, closing an empty session, and reading
 * issued receipts.
 */
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { TenantFixture } from "../../src/infrastructure/database/fixtures.js";
import { type StaffClient, idem, loginStaff } from "../helpers/clients.js";
import { type Harness, ORIGIN, TEST_PASSWORD, createHarness } from "../helpers/harness.js";
import request from "supertest";

let h: Harness;
let f: TenantFixture;
let manager: StaffClient;
let openSession: string; // open, with an order
let billSession: string; // bill requested (for reopen)
let emptySession: string; // open, no orders
let orderItemId: string;
let receiptId: string;

const setSubscription = (status: "active" | "suspended") =>
  h.migratorDb.transaction().execute(async (tx) => {
    await sql`SELECT set_config('app.tenant_id', ${f.tenantId}, true)`.execute(tx);
    const r = await tx
      .updateTable("subscriptions")
      .set({ status })
      .where("location_id", "=", f.locationId)
      .executeTakeFirst();
    expect(r.numUpdatedRows).toBe(1n);
  });

const seat = async (tableIndex: number) =>
  (await manager.post(`/tables/${f.tables[tableIndex]!.id}/sessions`, { guestCount: 2 })).body
    .session.id as string;
const order = async (sessionId: string) =>
  manager.post(
    `/sessions/${sessionId}/orders`,
    { items: [{ menuItemId: f.menu[0]!.id, quantity: 1 }] },
    idem(),
  );

beforeAll(async () => {
  h = await createHarness();
  f = await h.fixture({ planCode: "basic" });
  manager = await loginStaff(h.app, f.users.manager.email, TEST_PASSWORD);

  openSession = await seat(0);
  orderItemId = ((await order(openSession)).body.items as { id: string }[])[0]!.id;

  billSession = await seat(1);
  await order(billSession);
  expect((await manager.post(`/sessions/${billSession}/request-bill`)).status).toBe(204);

  const paid = await seat(2);
  await order(paid);
  const total = (await manager.get(`/sessions/${paid}/bill`)).body.totalYen as number;
  receiptId = (
    await manager.post(
      `/sessions/${paid}/checkout/cash`,
      { amountReceivedYen: total, expectedTotalYen: total },
      idem(),
    )
  ).body.receiptId;

  emptySession = await seat(3);
  await setSubscription("suspended");
});
afterAll(async () => h.close());

const menuItemBody = async () => {
  const menu = (await manager.get("/menu")).body as {
    categories: { id: string }[];
    taxRates: { id: string; code: string }[];
  };
  return {
    version: 1,
    categoryId: menu.categories[0]!.id,
    taxRateId: menu.taxRates.find((t) => t.code === "standard")!.id,
    priceYen: 999,
    nameJa: "変更",
  };
};

describe("suspended subscription: previously ungated dine-in writes are refused", () => {
  const cases: [string, () => Promise<request.Response>][] = [
    [
      "edit an order item",
      () => manager.patch(`/order-items/${orderItemId}`, { version: 1, quantity: 2 }),
    ],
    [
      "void an order item",
      () => manager.post(`/order-items/${orderItemId}/void`, { reason: "test" }),
    ],
    ["request the bill", () => manager.post(`/sessions/${openSession}/request-bill`)],
    ["reopen a bill-requested session", () => manager.post(`/sessions/${billSession}/reopen`)],
    ["view a dining session", () => manager.get(`/sessions/${openSession}`)],
    ["list tables (admin)", () => manager.get("/tables")],
    ["read a table QR", () => manager.get(`/tables/${f.tables[4]!.id}/qr`)],
    ["reissue a table QR", () => manager.post(`/tables/${f.tables[4]!.id}/qr/rotate`)],
    [
      "update a menu item",
      async () => manager.put(`/menu/items/${f.menu[0]!.id}`, await menuItemBody()),
    ],
    [
      "mark an item sold out",
      () => manager.patch(`/menu/items/${f.menu[0]!.id}/availability`, { isAvailable: false }),
    ],
    [
      "upload a menu photo",
      () =>
        request(h.app)
          .put(`/api/v1/menu/items/${f.menu[0]!.id}/image`)
          .set("Cookie", manager.cookie)
          .set("Origin", ORIGIN)
          .set("X-CSRF-Token", manager.csrf)
          .set("Content-Type", "image/png")
          .send(Buffer.from("not really an image")),
    ],
    [
      "upload a storefront logo",
      () =>
        request(h.app)
          .put("/api/v1/storefront/images/logo")
          .set("Cookie", manager.cookie)
          .set("Origin", ORIGIN)
          .set("X-CSRF-Token", manager.csrf)
          .set("Content-Type", "image/png")
          .send(Buffer.from("not really an image")),
    ],
  ];

  it.each(cases)("%s -> 403 feature_not_entitled", async (_name, call) => {
    const res = await call();
    expect(res.status, JSON.stringify(res.body)).toBe(403);
    expect(res.body.error.code).toBe("feature_not_entitled");
  });

  it("nothing was changed by the refused calls", async () => {
    await setSubscription("active");
    try {
      const view = (await manager.get(`/sessions/${openSession}`)).body;
      expect(view.session.status).toBe("open");
      expect(view.orders[0].items[0]).toMatchObject({ quantity: 1, status: "active" });
      expect((await manager.get(`/sessions/${billSession}`)).body.session.status).toBe(
        "bill_requested",
      );
      const menu = (await manager.get("/menu")).body.categories as {
        items: { id: string; priceYen: number; isAvailable: boolean }[];
      }[];
      const first = menu.flatMap((c) => c.items).find((i) => i.id === f.menu[0]!.id)!;
      expect(first).toMatchObject({ priceYen: f.menu[0]!.priceYen, isAvailable: true });
    } finally {
      await setSubscription("suspended");
    }
  });
});

describe("suspended subscription: wind-down and records stay available", () => {
  it("staff can still sign out guest phones of a table", async () => {
    expect((await manager.post(`/sessions/${openSession}/guests/revoke`)).status).toBe(204);
  });

  it("staff can still close an empty session (frees the table)", async () => {
    expect((await manager.post(`/sessions/${emptySession}/close`)).status).toBe(204);
  });

  it("issued receipts stay readable", async () => {
    const res = await manager.get(`/receipts/${receiptId}`);
    expect(res.status).toBe(200);
    expect(res.body.id).toBe(receiptId);
  });
});

describe("reactivation restores the gated writes", () => {
  it("gated writes pass the entitlement check again once the subscription is active", async () => {
    await setSubscription("active");
    // Past the gate: the item edit now reaches the business rule (tickets start in preparation).
    const edit = await manager.patch(`/order-items/${orderItemId}`, { version: 1, quantity: 2 });
    expect(edit.status).toBe(409);
    expect(edit.body.error.code).toBe("item_in_preparation");
    expect((await manager.post(`/sessions/${openSession}/request-bill`)).status).toBe(204);
    expect(
      (await manager.patch(`/menu/items/${f.menu[1]!.id}/availability`, { isAvailable: false }))
        .status,
    ).toBe(204);
  });
});
