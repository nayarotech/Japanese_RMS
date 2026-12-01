/**
 * Menu schedule changes reach open POS screens and table menus in real time (outbox -> relay -> Socket.IO), scoped to
 * the branch: another tenant's devices receive nothing, and guests get an id-only hint.
 */
import { type Server as HttpServer, createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { Emitter } from "@socket.io/redis-emitter";
import { type Socket, io as connect } from "socket.io-client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../../src/app.js";
import type { TenantFixture } from "../../src/infrastructure/database/fixtures.js";
import { relayOutboxBatch } from "../../src/infrastructure/events/relay.js";
import { createRedis } from "../../src/infrastructure/redis/redis.js";
import {
  type RealtimeControl,
  createSocketServer,
} from "../../src/infrastructure/websocket/socket-server.js";
import { joinAsGuest, loginStaff } from "../helpers/clients.js";
import { type Harness, TEST_PASSWORD, createHarness } from "../helpers/harness.js";

let h: Harness;
let A: TenantFixture;
let B: TenantFixture;
let http: HttpServer;
let rt: RealtimeControl;
let url = "";
let emitter: Emitter;
let emitterRedis: ReturnType<typeof createRedis>;
let pub: ReturnType<typeof createRedis>;
let sub: ReturnType<typeof createRedis>;
const sockets: Socket[] = [];

const socketFor = (cookie: string) => {
  const s = connect(url, {
    path: "/socket.io",
    transports: ["websocket"],
    extraHeaders: { cookie },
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
const nextEvent = (s: Socket, event: string) =>
  new Promise<Record<string, unknown>>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`timeout waiting for ${event}`)), 3000);
    s.once(event, (p: Record<string, unknown>) => {
      clearTimeout(t);
      resolve(p);
    });
  });
const relay = async () => {
  await new Promise((r) => setTimeout(r, 50));
  while ((await relayOutboxBatch(h.relayDb, emitter)) > 0) {
    /* drain */
  }
};

beforeAll(async () => {
  h = await createHarness();
  [A, B] = await Promise.all([h.fixture(), h.fixture()]);
  pub = createRedis(h.deps.config, "test-pub");
  sub = createRedis(h.deps.config, "test-sub");
  http = createServer(createApp(h.deps));
  rt = createSocketServer(http, h.deps, { pub, sub });
  await new Promise<void>((resolve) => http.listen(0, resolve));
  url = `http://127.0.0.1:${String((http.address() as AddressInfo).port)}`;
  emitterRedis = createRedis(h.deps.config, "test-emitter");
  emitter = new Emitter(emitterRedis);
  await relay(); // flush rows left by earlier test files
});
afterAll(async () => {
  for (const s of sockets) s.disconnect();
  await rt.io.close();
  await Promise.allSettled([pub.quit(), sub.quit(), emitterRedis.quit()]);
  await h.close();
});

describe("menu.availability.changed", () => {
  it("an admin schedule change reaches this branch's POS and table guests only", async () => {
    const [manager, cashier, bOwner] = await Promise.all([
      loginStaff(h.app, A.users.manager.email, TEST_PASSWORD),
      loginStaff(h.app, A.users.cashier.email, TEST_PASSWORD),
      loginStaff(h.app, B.users.owner.email, TEST_PASSWORD),
    ]);
    const guest = await joinAsGuest(h.app, A.tables[0]!.qrToken);
    const pos = socketFor(cashier.cookie);
    const table = socketFor(guest.cookie);
    const other = socketFor(bOwner.cookie);
    await Promise.all([connected(pos), connected(table), connected(other)]);
    const otherSeen: string[] = [];
    other.onAny((e: string) => otherSeen.push(e));

    const created = await manager.post("/menus", {
      nameJa: "ランチ",
      nameEn: "Lunch",
      descriptionJa: null,
      descriptionEn: null,
      menuType: "lunch",
      availabilityMode: "scheduled",
      isActive: true,
      displayOrder: 1,
      schedules: [{ dayOfWeek: 1, startTime: "11:00", endTime: "15:00", isActive: true }],
      itemIds: [A.menu[12]!.id],
    });
    expect(created.status).toBe(201);
    const posHint = nextEvent(pos, "menu.availability.changed");
    const guestHint = nextEvent(table, "menu.availability.changed");
    await relay();
    expect(await posHint).toMatchObject({ menuId: created.body.id, change: "created" });
    expect(await guestHint).toEqual({ menuId: created.body.id, eventId: expect.any(String) });
    await new Promise((r) => setTimeout(r, 200));
    expect(otherSeen).toEqual([]);
  });
});
