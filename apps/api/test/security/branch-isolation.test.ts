/**
 * Cross-BRANCH isolation inside ONE tenant (audit B-12 / S-M1, checklist X-6).
 *
 * PostgreSQL RLS isolates tenants only; branches (locations) are isolated by the application, which scopes every
 * lookup by the session's `location_id`. These tests pin that behaviour down so a regression cannot silently expose
 * one branch's orders, tables, menus, receipts, online customers or real-time events to another branch's staff.
 *
 * Fixture: one tenant, three branches, each with its own staff, tables, menu, default menu and subscription.
 *   A = Standard + online ordering (the "victim" branch, with live orders, a receipt and an online order)
 *   B = Standard + online ordering (the "attacker" branch: B's OWNER has every permission at B)
 *   C = Basic (dine-in only), for per-branch entitlement resolution
 * A's owner is ALSO a waiter at B (multi-branch user) for the branch-selection tests.
 */
import { randomUUID } from "node:crypto";
import { type Server as HttpServer, createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { Emitter } from "@socket.io/redis-emitter";
import { type Socket, io as connect } from "socket.io-client";
import { sql } from "kysely";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../../src/app.js";
import {
  type TenantFixture,
  addBranchFixture,
} from "../../src/infrastructure/database/fixtures.js";
import { relayOutboxBatch } from "../../src/infrastructure/events/relay.js";
import { createRedis } from "../../src/infrastructure/redis/redis.js";
import {
  type RealtimeControl,
  createSocketServer,
} from "../../src/infrastructure/websocket/socket-server.js";
import { resolveEntitlements } from "../../src/modules/entitlements/index.js";
import { type StaffClient, idem, joinAsGuest, loginStaff } from "../helpers/clients.js";
import { type Harness, ORIGIN, TEST_PASSWORD, createHarness } from "../helpers/harness.js";
import { storefront } from "../helpers/online.js";

let h: Harness;
let A: TenantFixture;
let B: TenantFixture;
let C: TenantFixture;

// Branch A staff (victim) and branch B owner (attacker, every permission at B).
let aManager: StaffClient;
let aCashier: StaffClient;
let aKitchen: StaffClient;
let bOwner: StaffClient;

// Branch A resources created through the real API.
let aSessionId: string; // open dining session with an order
let aOrderItemId: string;
let aKitchenItemId: string;
let aTicketId: string;
let aClosedSessionId: string; // settled
let aReceiptId: string;
let aMenuId: string;
let aCategoryId: string;
let aOnlineOrderId: string;

const item = (f: TenantFixture, nameEn: string) => {
  const m = f.menu.find((x) => x.nameEn === nameEn);
  if (!m) throw new Error(`menu item ${nameEn} missing`);
  return m;
};

const slug = () => randomUUID().slice(0, 8);

beforeAll(async () => {
  h = await createHarness();
  A = await h.fixture({ planCode: "standard", online: true });
  B = await addBranchFixture(h.migratorDb, A, {
    slug: slug(),
    password: TEST_PASSWORD,
    planCode: "standard",
    online: true,
    alsoMembers: [{ userId: A.users.owner.id, role: "waiter" }],
  });
  C = await addBranchFixture(h.migratorDb, A, {
    slug: slug(),
    password: TEST_PASSWORD,
    planCode: "basic",
  });
  expect(B.tenantId).toBe(A.tenantId);
  expect(C.tenantId).toBe(A.tenantId);
  expect(new Set([A.locationId, B.locationId, C.locationId]).size).toBe(3);

  [aManager, aCashier, aKitchen, bOwner] = await Promise.all([
    loginStaff(h.app, A.users.manager.email, TEST_PASSWORD),
    loginStaff(h.app, A.users.cashier.email, TEST_PASSWORD),
    loginStaff(h.app, A.users.kitchen.email, TEST_PASSWORD),
    loginStaff(h.app, B.users.owner.email, TEST_PASSWORD),
  ]);
  expect(bOwner.me.location.id).toBe(B.locationId);
  expect(bOwner.me.role).toBe("owner");

  // A: an open table with an order (two lines) and its kitchen ticket.
  aSessionId = (await aCashier.post(`/tables/${A.tables[0]!.id}/sessions`, { guestCount: 2 })).body
    .session.id;
  const order = await aCashier.post(
    `/sessions/${aSessionId}/orders`,
    {
      items: [
        { menuItemId: item(A, "Shoyu ramen").id, quantity: 1 },
        { menuItemId: item(A, "Green tea").id, quantity: 1 },
      ],
    },
    idem(),
  );
  expect(order.status, JSON.stringify(order.body)).toBe(201);
  aOrderItemId = (order.body.items as { id: string }[])[0]!.id;
  const tickets = (await aKitchen.get("/kitchen/tickets")).body.tickets as {
    id: string;
    orderId: string;
    items: { id: string }[];
  }[];
  const ticket = tickets.find((t) => t.orderId === order.body.id)!;
  aTicketId = ticket.id;
  aKitchenItemId = ticket.items[0]!.id;

  // A: a settled table (payment + receipt).
  aClosedSessionId = (await aCashier.post(`/tables/${A.tables[1]!.id}/sessions`, { guestCount: 1 }))
    .body.session.id;
  await aCashier.post(
    `/sessions/${aClosedSessionId}/orders`,
    { items: [{ menuItemId: item(A, "Edamame").id, quantity: 1 }] },
    idem(),
  );
  const bill = (await aCashier.get(`/sessions/${aClosedSessionId}/bill`)).body;
  const paid = await aCashier.post(
    `/sessions/${aClosedSessionId}/checkout/cash`,
    { amountReceivedYen: 1000, expectedTotalYen: bill.totalYen },
    idem(),
  );
  expect(paid.status, JSON.stringify(paid.body)).toBe(201);
  aReceiptId = paid.body.receiptId;

  // A: menu + category ids, and a pending online pickup order with customer contact data.
  aMenuId = ((await aManager.get("/menus")).body.menus as { id: string }[])[0]!.id;
  aCategoryId = ((await aManager.get("/menu")).body.categories as { id: string }[])[0]!.id;
  aOnlineOrderId = (
    await storefront(h.app, A.storeToken!).place("pickup", [
      { menuItemId: item(A, "Karaage set meal").id, quantity: 2 },
    ])
  ).onlineOrderId;
});
afterAll(async () => h.close());

/** Snapshot of everything the attacks below must leave untouched (read with A's own staff). */
async function branchASnapshot(): Promise<Record<string, unknown>> {
  const view = (await aCashier.get(`/sessions/${aSessionId}`)).body;
  const kitchen = (await aKitchen.get("/kitchen/tickets")).body.tickets as {
    id: string;
    items: { id: string; status: string }[];
  }[];
  const menu = (await aManager.get("/menu")).body.categories as {
    items: { id: string; priceYen: number; isAvailable: boolean; nameJa: string }[];
  }[];
  const tables = (await aManager.get("/tables")).body.tables as { id: string; name: string }[];
  const online = (await aCashier.get(`/online-orders/${aOnlineOrderId}`)).body;
  return {
    session: { status: view.session.status, orders: view.orders, totalYen: view.bill.totalYen },
    kitchen: kitchen.find((t) => t.id === aTicketId),
    menu: menu.flatMap((c) => c.items),
    tables,
    onlineStatus: online.status as string,
    menus: (await aManager.get("/menus")).body.menus as unknown[],
  };
}

describe("1. orders and dining sessions: branch B cannot read or change branch A's", () => {
  // Bodies are thunks: the ids only exist after beforeAll has run.
  const cases: [string, () => string, (() => object) | null][] = [
    ["GET", () => `/sessions/${aSessionId}`, null],
    ["GET", () => `/sessions/${aSessionId}/bill`, null],
    ["POST", () => `/sessions/${aSessionId}/request-bill`, () => ({})],
    ["POST", () => `/sessions/${aClosedSessionId}/reopen`, () => ({})],
    ["POST", () => `/sessions/${aSessionId}/guests/revoke`, () => ({})],
    ["POST", () => `/sessions/${aSessionId}/close`, () => ({})],
    ["PATCH", () => `/order-items/${aOrderItemId}`, () => ({ version: 1, quantity: 9 })],
    ["POST", () => `/order-items/${aOrderItemId}/void`, () => ({ reason: "attack" })],
    ["POST", () => `/kitchen/items/${aKitchenItemId}/ready`, () => ({})],
    ["POST", () => `/kitchen/tickets/${aTicketId}/ready`, () => ({})],
    ["POST", () => `/floor/items/${aKitchenItemId}/serve`, () => ({})],
    ["POST", () => `/floor/tickets/${aTicketId}/serve`, () => ({})],
    ["POST", () => "/floor/items/pickup", () => ({ kitchenItemIds: [aKitchenItemId] })],
    ["POST", () => "/floor/items/serve", () => ({ kitchenItemIds: [aKitchenItemId] })],
  ];
  it.each(cases)("%s %s -> 404", async (method, path, body) => {
    const res =
      method === "GET"
        ? await bOwner.get(path())
        : method === "PATCH"
          ? await bOwner.patch(path(), body?.())
          : await bOwner.post(path(), body?.());
    expect(res.status, JSON.stringify(res.body)).toBe(404);
  });

  it("cannot place an order onto branch A's table session", async () => {
    const before = await branchASnapshot();
    const res = await bOwner.post(
      `/sessions/${aSessionId}/orders`,
      { items: [{ menuItemId: item(B, "Shoyu ramen").id, quantity: 1 }] },
      idem(),
    );
    expect(res.status).toBe(404);
    expect(await branchASnapshot()).toEqual(before);
  });

  it("branch B list endpoints never show branch A's tables, sessions, tickets or ready food", async () => {
    const floor = (await bOwner.get("/floor/tables")).body.tables as {
      id: string;
      session: { id: string } | null;
    }[];
    expect(floor.length).toBe(B.tables.length);
    expect(floor.every((t) => B.tables.some((b) => b.id === t.id))).toBe(true);
    expect(floor.some((t) => t.session?.id === aSessionId)).toBe(false);

    const tickets = (await bOwner.get("/kitchen/tickets")).body.tickets as { id: string }[];
    expect(tickets.some((t) => t.id === aTicketId)).toBe(false);
    const ready = (await bOwner.get("/floor/ready-items")).body.items as {
      kitchenItemId: string;
    }[];
    expect(ready.some((i) => i.kitchenItemId === aKitchenItemId)).toBe(false);
    const board = JSON.stringify((await bOwner.get("/floor/board")).body);
    expect(board).not.toContain(aSessionId);
    expect(board).not.toContain(aTicketId);
  });

  it("all of the above left branch A unchanged (guest devices still signed in, order intact)", async () => {
    const view = (await aCashier.get(`/sessions/${aSessionId}`)).body;
    expect(view.session.status).toBe("open");
    expect(view.orders).toHaveLength(1);
    expect(view.orders[0].items[0].quantity).toBe(1);
    expect(view.orders[0].items[0].status).toBe("active");
    // A guest can still join and see A's session (the B "guests/revoke" and "close" did nothing).
    const guest = await joinAsGuest(h.app, A.tables[0]!.qrToken);
    expect((await guest.session()).status).toBe(200);
  });
});

describe("2. tables: branch B cannot change branch A's tables", () => {
  it.each([
    ["PATCH", () => `/tables/${A.tables[2]!.id}`, { version: 1, name: "HACKED" }],
    // A.tables[0] is occupied: deactivating it must not reveal that ("table_occupied") to another branch.
    ["PATCH", () => `/tables/${A.tables[0]!.id}`, { version: 1, isActive: false }],
    ["GET", () => `/tables/${A.tables[2]!.id}/qr`, undefined],
    ["POST", () => `/tables/${A.tables[2]!.id}/qr/rotate`, {}],
    ["POST", () => `/tables/${A.tables[2]!.id}/sessions`, { guestCount: 2 }],
  ] as const)("%s %s -> 404", async (method, path, body) => {
    const res =
      method === "GET"
        ? await bOwner.get(path())
        : method === "PATCH"
          ? await bOwner.patch(path(), body)
          : await bOwner.post(path(), body);
    expect(res.status, JSON.stringify(res.body)).toBe(404);
  });

  it("branch A's table is unchanged, its printed QR still works, and B's table list excludes it", async () => {
    const aTables = (await aManager.get("/tables")).body.tables as {
      id: string;
      name: string;
      version: number;
    }[];
    const t = aTables.find((x) => x.id === A.tables[2]!.id)!;
    expect(t.name).toBe(A.tables[2]!.name);
    expect(t.version).toBe(1);
    const qr = await request(h.app).get(`/api/v1/public/tables/${A.tables[2]!.qrToken}`);
    expect(qr.status).toBe(200);
    const free = (
      (await aManager.get("/floor/tables")).body.tables as { id: string; state: string }[]
    ).find((x) => x.id === A.tables[2]!.id)!;
    expect(free.state).toBe("free");

    const bTables = (await bOwner.get("/tables")).body.tables as { id: string }[];
    expect(bTables.some((x) => A.tables.some((a) => a.id === x.id))).toBe(false);
  });
});

describe("3. menus: branch B cannot alter or use branch A's menu", () => {
  const bMenuRefs = async () => {
    const menu = (await bOwner.get("/menu")).body as {
      categories: { id: string }[];
      taxRates: { id: string; code: string }[];
    };
    return {
      categoryId: menu.categories[0]!.id,
      taxRateId: menu.taxRates.find((t) => t.code === "standard")!.id,
    };
  };

  it("direct edits of A's items and menus -> 404", async () => {
    const before = await branchASnapshot();
    const refs = await bMenuRefs();
    const aItem = item(A, "Edamame").id;
    const results = await Promise.all([
      bOwner.put(`/menu/items/${aItem}`, {
        ...refs,
        version: 1,
        priceYen: 1,
        nameJa: "改ざん",
      }),
      bOwner.patch(`/menu/items/${aItem}/availability`, { isAvailable: false }),
      bOwner.del(`/menu/items/${aItem}/image`),
      bOwner.put(`/menus/${aMenuId}`, {
        version: 1,
        nameJa: "改ざん",
        menuType: "custom",
        availabilityMode: "operating_hours",
        isActive: false,
        displayOrder: 0,
        schedules: [],
        itemIds: [],
      }),
      bOwner.del(`/menus/${aMenuId}`, { version: 1 }),
    ]);
    for (const res of results) expect(res.status, JSON.stringify(res.body)).toBe(404);
    expect(await branchASnapshot()).toEqual(before);
  });

  it("B cannot reference A's category, tax rate or items from its own menu writes", async () => {
    const refs = await bMenuRefs();
    const aTax = (
      (await aManager.get("/menu")).body.taxRates as { id: string; code: string }[]
    ).find((t) => t.code === "standard")!.id;
    const newItem = (over: object) =>
      bOwner.post("/menu/items", { ...refs, priceYen: 500, nameJa: "テスト", ...over });

    // Sanity: the same body with B's own references is accepted.
    expect((await newItem({})).status).toBe(201);
    for (const res of [
      await newItem({ categoryId: aCategoryId }),
      await newItem({ taxRateId: aTax }),
      await newItem({ takeoutTaxRateId: aTax }),
    ]) {
      expect(res.status, JSON.stringify(res.body)).toBeGreaterThanOrEqual(400);
      expect(res.status).toBeLessThan(500);
    }

    const menuWithAItem = await bOwner.post("/menus", {
      nameJa: `B ${slug()}`,
      menuType: "custom",
      availabilityMode: "operating_hours",
      isActive: true,
      displayOrder: 1,
      schedules: [],
      itemIds: [item(A, "Edamame").id],
    });
    expect(menuWithAItem.status, JSON.stringify(menuWithAItem.body)).toBeGreaterThanOrEqual(400);
    expect(menuWithAItem.status).toBeLessThan(500);

    const sf = (await bOwner.get("/storefront")).body as { version: number };
    const featured = await bOwner.put("/storefront", {
      version: sf.version,
      displayName: null,
      description: { ja: null, en: null },
      announcement: { ja: null, en: null },
      phone: null,
      address: { ja: null, en: null },
      accentColor: null,
      featuredItemIds: [item(A, "Edamame").id],
    });
    expect(featured.status, JSON.stringify(featured.body)).toBeGreaterThanOrEqual(400);
    expect(featured.status).toBeLessThan(500);
  });

  it("B cannot order A's menu items onto its own table (POS and QR)", async () => {
    const bSession = (await bOwner.post(`/tables/${B.tables[0]!.id}/sessions`, { guestCount: 1 }))
      .body.session.id as string;
    const pos = await bOwner.post(
      `/sessions/${bSession}/orders`,
      { items: [{ menuItemId: item(A, "Shoyu ramen").id, quantity: 1 }] },
      idem(),
    );
    expect(pos.status, JSON.stringify(pos.body)).toBe(422);
    const guest = await joinAsGuest(h.app, B.tables[0]!.qrToken);
    const qr = await guest.order([{ menuItemId: item(A, "Shoyu ramen").id, quantity: 1 }]);
    expect(qr.status, JSON.stringify(qr.body)).toBe(422);
    const bill = (await bOwner.get(`/sessions/${bSession}/bill`)).body;
    expect(bill.lines).toHaveLength(0);
  });

  it("B's menu, menus list and orderable menu contain none of A's items or menus", async () => {
    const aItemIds = new Set(A.menu.map((m) => m.id));
    const ids = (body: { categories: { items: { id: string }[] }[] }) =>
      body.categories.flatMap((c) => c.items.map((i) => i.id));
    expect(ids((await bOwner.get("/menu")).body).some((id) => aItemIds.has(id))).toBe(false);
    expect(ids((await bOwner.get("/menu/orderable")).body).some((id) => aItemIds.has(id))).toBe(
      false,
    );
    const bMenus = (await bOwner.get("/menus")).body.menus as { id: string; itemIds: string[] }[];
    expect(bMenus.some((m) => m.id === aMenuId)).toBe(false);
    expect(bMenus.flatMap((m) => m.itemIds).some((id) => aItemIds.has(id))).toBe(false);
  });
});

describe("4. receipts, payments and online customers: branch B cannot reach branch A's", () => {
  it("A's receipt and A's settlement endpoints -> 404", async () => {
    expect((await bOwner.get(`/receipts/${aReceiptId}`)).status).toBe(404);
    const pay = await bOwner.post(
      `/sessions/${aSessionId}/checkout/cash`,
      { amountReceivedYen: 99_999, expectedTotalYen: 1 },
      idem(),
    );
    expect(pay.status).toBe(404);
    // A can still read its own receipt, and its open table is still unpaid.
    expect((await aCashier.get(`/receipts/${aReceiptId}`)).status).toBe(200);
    expect((await aCashier.get(`/sessions/${aSessionId}`)).body.session.status).toBe("open");
  });

  it.each([
    ["GET", () => `/online-orders/${aOnlineOrderId}`, undefined],
    ["GET", () => `/online-orders/${aOnlineOrderId}/contact`, undefined],
    ["POST", () => `/online-orders/${aOnlineOrderId}/accept`, {}],
    ["POST", () => `/online-orders/${aOnlineOrderId}/reject`, { reason: "store_busy" }],
    ["POST", () => `/online-orders/${aOnlineOrderId}/cancel`, { reason: "other" }],
    ["POST", () => `/online-orders/${aOnlineOrderId}/complete`, {}],
    [
      "POST",
      () => `/online-orders/${aOnlineOrderId}/payments/cash`,
      { amountReceivedYen: 5000, expectedTotalYen: 1960 },
    ],
  ] as const)("online %s %s -> 404 (contact data stays private)", async (method, path, body) => {
    const res =
      method === "GET" ? await bOwner.get(path()) : await bOwner.post(path(), body, idem());
    expect(res.status, JSON.stringify(res.body)).toBe(404);
    expect(JSON.stringify(res.body)).not.toContain("Taro");
  });

  it("A's online order is untouched and absent from B's list", async () => {
    expect((await aCashier.get(`/online-orders/${aOnlineOrderId}`)).body.status).toBe(
      "pending_acceptance",
    );
    const list = JSON.stringify((await bOwner.get("/online-orders")).body);
    expect(list).not.toContain(aOnlineOrderId);
  });
});

describe("5. WebSocket: branch B devices receive none of branch A's events", () => {
  let http: HttpServer;
  let rt: RealtimeControl;
  let url: string;
  let pub: ReturnType<typeof createRedis>;
  let sub: ReturnType<typeof createRedis>;
  let emitterRedis: ReturnType<typeof createRedis>;
  let emitter: Emitter;
  const sockets: Socket[] = [];

  const socketFor = (cookie: string) => {
    const s = connect(url, {
      path: "/socket.io",
      transports: ["websocket"],
      extraHeaders: { cookie, origin: ORIGIN },
      reconnection: false,
      forceNew: true,
    });
    sockets.push(s);
    return s;
  };
  const connected = (s: Socket) =>
    new Promise<void>((resolve, reject) => {
      s.once("session.ready", () => resolve());
      s.once("connect_error", (e) => reject(e));
    });
  const collect = (s: Socket) => {
    const seen: { event: string; payload: unknown }[] = [];
    s.onAny((event: string, payload: unknown) => seen.push({ event, payload }));
    return seen;
  };
  const relay = async () => {
    await new Promise((r) => setTimeout(r, 50));
    while ((await relayOutboxBatch(h.relayDb, emitter)) > 0) {
      /* drain */
    }
  };

  beforeAll(async () => {
    pub = createRedis(h.deps.config, "branch-pub");
    sub = createRedis(h.deps.config, "branch-sub");
    emitterRedis = createRedis(h.deps.config, "branch-emitter");
    emitter = new Emitter(emitterRedis);
    http = createServer(createApp(h.deps));
    rt = createSocketServer(http, h.deps, { pub, sub });
    await new Promise<void>((resolve) => http.listen(0, resolve));
    url = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
    await relay(); // flush events from the setup above
  });
  afterAll(async () => {
    for (const s of sockets) s.disconnect();
    await rt.io.close();
    await Promise.allSettled([pub.quit(), sub.quit(), emitterRedis.quit()]);
  });

  it("POS, kitchen, Floor and online events of A reach A's devices only", async () => {
    const [bCashier, bKitchen, bWaiter, aOwnerAtB] = await Promise.all([
      loginStaff(h.app, B.users.cashier.email, TEST_PASSWORD),
      loginStaff(h.app, B.users.kitchen.email, TEST_PASSWORD),
      loginStaff(h.app, B.users.waiter.email, TEST_PASSWORD),
      // Multi-branch user signed in at B: must not hear A even though they own A.
      loginStaff(h.app, A.users.owner.email, TEST_PASSWORD, { locationId: B.locationId }),
    ]);
    const aWaiter = await loginStaff(h.app, A.users.waiter.email, TEST_PASSWORD);
    const aPos = socketFor(aCashier.cookie);
    const aKds = socketFor(aKitchen.cookie);
    const aFloor = socketFor(aWaiter.cookie);
    const bSockets = [bOwner, bCashier, bKitchen, bWaiter, aOwnerAtB].map((c) =>
      socketFor(c.cookie),
    );
    await Promise.all([aPos, aKds, aFloor, ...bSockets].map(connected));
    const aPosSeen = collect(aPos);
    const aKdsSeen = collect(aKds);
    const aFloorSeen = collect(aFloor);
    const bSeen = bSockets.map(collect);

    // A: new order -> kitchen ready -> online order arrives.
    const session = (await aCashier.post(`/tables/${A.tables[3]!.id}/sessions`, { guestCount: 1 }))
      .body.session.id as string;
    const order = await aCashier.post(
      `/sessions/${session}/orders`,
      { items: [{ menuItemId: item(A, "Matcha ice cream").id, quantity: 1 }] },
      idem(),
    );
    const ticket = (
      (await aKitchen.get("/kitchen/tickets")).body.tickets as {
        id: string;
        orderId: string;
      }[]
    ).find((t) => t.orderId === order.body.id)!;
    expect((await aKitchen.post(`/kitchen/tickets/${ticket.id}/ready`)).status).toBe(200);
    await storefront(h.app, A.storeToken!).place("pickup", [
      { menuItemId: item(A, "Karaage set meal").id, quantity: 2 },
    ]);
    await relay();
    await new Promise((r) => setTimeout(r, 300));

    expect(aPosSeen.map((e) => e.event)).toContain("order.created");
    expect(aKdsSeen.map((e) => e.event)).toContain("kitchen.ticket.created");
    expect(aFloorSeen.map((e) => e.event)).toContain("waiter.food.ready");
    for (const seen of bSeen) expect(seen).toEqual([]);
  });
});

describe("6. subscription entitlements resolve per branch", () => {
  it("each branch resolves its own plan", async () => {
    const [a, b, c] = await h.asTenant(A.tenantId, (tx) =>
      Promise.all([
        resolveEntitlements(tx, A.locationId),
        resolveEntitlements(tx, B.locationId),
        resolveEntitlements(tx, C.locationId),
      ]),
    );
    expect(a.planCode).toBe("standard");
    expect(b.planCode).toBe("standard");
    expect(c.planCode).toBe("basic");
    expect(a.features.has("online_ordering")).toBe(true);
    expect(c.features.has("online_ordering")).toBe(false);
    expect(c.features.has("dine_in_pos")).toBe(true);
  });

  it("staff see their own branch's features, and Basic branch C is refused online ordering", async () => {
    const cOwner = await loginStaff(h.app, C.users.owner.email, TEST_PASSWORD);
    expect(bOwner.me).toMatchObject({ location: { id: B.locationId } });
    expect((bOwner.me as unknown as { features: string[] }).features).toContain("online_ordering");
    expect((cOwner.me as unknown as { features: string[] }).features).not.toContain(
      "online_ordering",
    );
    const online = await cOwner.get("/online-orders");
    expect(online.status).toBe(403);
    expect(online.body.error.code).toBe("feature_not_entitled");
  });

  it("suspending branch B's subscription stops B only; branch A keeps working", async () => {
    const setStatus = (status: "active" | "suspended") =>
      h.migratorDb.transaction().execute(async (tx) => {
        // FORCE RLS applies to the migrator (table owner) too: set the tenant context like the fixtures do.
        await sql`SELECT set_config('app.tenant_id', ${A.tenantId}, true)`.execute(tx);
        await tx
          .updateTable("subscriptions")
          .set({ status })
          .where("location_id", "=", B.locationId)
          .executeTakeFirst()
          .then((r) => {
            expect(r.numUpdatedRows).toBe(1n);
          });
      });
    await setStatus("suspended");
    try {
      const bCashier = await loginStaff(h.app, B.users.cashier.email, TEST_PASSWORD);
      const denied = await bCashier.post(`/tables/${B.tables[5]!.id}/sessions`, { guestCount: 1 });
      expect(denied.status).toBe(403);
      expect(denied.body.error.code).toBe("feature_not_entitled");
      const ok = await aCashier.post(`/tables/${A.tables[5]!.id}/sessions`, { guestCount: 1 });
      expect(ok.status).toBe(201);
    } finally {
      await setStatus("active");
    }
  });
});

describe("7. branch selection at login never grants access the user does not have", () => {
  const login = (email: string, locationId?: string) =>
    request(h.app)
      .post("/api/v1/auth/login")
      .set("Origin", ORIGIN)
      .send({ email, password: TEST_PASSWORD, ...(locationId ? { locationId } : {}) });

  it("a single-branch user cannot select another branch of the same tenant", async () => {
    const res = await login(B.users.owner.email, A.locationId);
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe("no_location_access");
    expect(res.headers["set-cookie"]).toBeUndefined();
  });

  it("an unknown or foreign branch id is refused", async () => {
    expect((await login(B.users.owner.email, randomUUID())).status).toBe(403);
  });

  it("a multi-branch user gets exactly the role of the branch they select", async () => {
    const atB = await loginStaff(h.app, A.users.owner.email, TEST_PASSWORD, {
      locationId: B.locationId,
    });
    expect(atB.me).toMatchObject({ role: "waiter", location: { id: B.locationId } });
    // Owner of A, but only a waiter at B: no owner/manager powers at B ...
    expect((await atB.patch(`/tables/${B.tables[0]!.id}`, { version: 1, name: "X" })).status).toBe(
      403,
    );
    expect((await atB.get("/receipts/" + aReceiptId)).status).toBe(403);
    // ... and the B session cannot see A's data either.
    expect((await atB.get(`/sessions/${aSessionId}`)).status).toBe(404);

    const atA = await loginStaff(h.app, A.users.owner.email, TEST_PASSWORD, {
      locationId: A.locationId,
    });
    expect(atA.me).toMatchObject({ role: "owner", location: { id: A.locationId } });
    expect((await atA.get(`/sessions/${aSessionId}`)).status).toBe(200);
  });

  // Phase 2C: the server no longer picks a branch for a multi-branch user; it asks (and lists only their own).
  it("without a selection a multi-branch user must choose; no session is created", async () => {
    const res = await login(A.users.owner.email);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("location_selection_required");
    expect(res.headers["set-cookie"]).toBeUndefined();
    const choices = res.body.error.details.locations as { locationId: string; role: string }[];
    expect(choices.map((c) => [c.locationId, c.role]).sort()).toEqual(
      [
        [A.locationId, "owner"],
        [B.locationId, "waiter"],
      ].sort(),
    );
    expect(choices.map((c) => c.locationId)).not.toContain(C.locationId);
  });

  it("removing a branch membership ends that branch's sessions on the next request", async () => {
    const atB = await loginStaff(h.app, A.users.owner.email, TEST_PASSWORD, {
      locationId: B.locationId,
    });
    expect((await atB.get("/floor/tables")).status).toBe(200);
    await h.migratorDb.transaction().execute(async (tx) => {
      await sql`SELECT set_config('app.tenant_id', ${A.tenantId}, true)`.execute(tx);
      const removed = await tx
        .deleteFrom("location_memberships")
        .where("location_id", "=", B.locationId)
        .where("user_id", "=", A.users.owner.id)
        .executeTakeFirst();
      expect(removed.numDeletedRows).toBe(1n);
    });
    expect((await atB.get("/floor/tables")).status).toBe(401);
    expect((await login(A.users.owner.email, B.locationId)).status).toBe(403);
  });
});
