/**
 * Redis outage (audit R-1 / R-3, checklist X-4): PostgreSQL is the source of truth, Redis is disposable.
 *
 * With Redis unreachable:
 * - /health/ready stays 200 (DB only), so a Redis blip does not pull every API replica out of the load balancer;
 * - /health/deps reports Redis as unavailable (503) for alerting;
 * - the dine-in POS flow (login, seat, order, bill, cash checkout) works over HTTP without waiting on Redis;
 * - rate limits are STILL enforced (in-memory insurance limiter), never skipped.
 */
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadConfig } from "@restaurant-platform/config";
import type { TenantFixture } from "../../src/infrastructure/database/fixtures.js";
import { createRedis } from "../../src/infrastructure/redis/redis.js";
import { idem, loginStaff } from "../helpers/clients.js";
import { type Harness, ORIGIN, TEST_PASSWORD, createHarness } from "../helpers/harness.js";

/** A Redis client pointed at a closed port: it never becomes ready (simulates an outage). */
function unreachableRedis() {
  const config = loadConfig(process.env);
  const client = createRedis({ ...config, REDIS_URL: "redis://127.0.0.1:1" }, "outage-test");
  client.on("error", () => {
    /* expected: connection refused */
  });
  return client;
}

/** Fails the test if a request had to wait on Redis reconnects (the outage must not slow the POS down). */
const FAST_MS = 1500;
async function timed<T>(fn: () => Promise<T>): Promise<{ result: T; ms: number }> {
  const started = performance.now();
  const result = await fn();
  return { result, ms: performance.now() - started };
}

describe("Redis available (baseline)", () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness();
  });
  afterAll(async () => h.close());

  it("readiness and dependency status are ok", async () => {
    const ready = await request(h.app).get("/health/ready");
    expect(ready.status).toBe(200);
    // The shared test client may still be connecting on the very first call; wait for it.
    await h.deps.redis.ping();
    const deps = await request(h.app).get("/health/deps");
    expect(deps.status).toBe(200);
    expect(deps.body).toEqual({ status: "ok", database: "ok", redis: "ok" });
  });
});

describe("Redis unavailable", () => {
  let h: Harness;
  let f: TenantFixture;
  beforeAll(async () => {
    h = await createHarness({ redis: unreachableRedis() });
    f = await h.fixture();
  });
  afterAll(async () => h.close());

  it("readiness stays 200: only PostgreSQL decides whether this replica can serve", async () => {
    const { result: res, ms } = await timed(() => request(h.app).get("/health/ready"));
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: "ready" });
    expect(ms).toBeLessThan(FAST_MS);
  });

  it("/health/deps reports Redis as unavailable (for alerting), quickly", async () => {
    const { result: res, ms } = await timed(() => request(h.app).get("/health/deps"));
    expect(res.status).toBe(503);
    expect(res.body).toEqual({ status: "degraded", database: "ok", redis: "unavailable" });
    expect(ms).toBeLessThan(FAST_MS);
  });

  it("POS keeps working over HTTP: login, seat, order, bill, cash checkout", async () => {
    const login = await timed(() => loginStaff(h.app, f.users.cashier.email, TEST_PASSWORD));
    expect(login.ms).toBeLessThan(FAST_MS);
    const cashier = login.result;

    const table = f.tables[0]!;
    const seat = await timed(() => cashier.post(`/tables/${table.id}/sessions`, { guestCount: 2 }));
    expect(seat.result.status).toBe(201);
    expect(seat.ms).toBeLessThan(FAST_MS);
    const sessionId = seat.result.body.session.id as string;

    const ramen = f.menu.find((m) => m.nameEn === "Shoyu ramen")!;
    const order = await timed(() =>
      cashier.post(
        `/sessions/${sessionId}/orders`,
        { items: [{ menuItemId: ramen.id, quantity: 2 }] },
        idem(),
      ),
    );
    expect(order.result.status).toBe(201);
    expect(order.ms).toBeLessThan(FAST_MS);

    const bill = await cashier.get(`/sessions/${sessionId}/bill`);
    expect(bill.status).toBe(200);
    const total = bill.body.totalYen as number;
    expect(total).toBe(ramen.priceYen * 2);

    const checkout = await timed(() =>
      cashier.post(
        `/sessions/${sessionId}/checkout/cash`,
        { amountReceivedYen: 5000, expectedTotalYen: total },
        idem(),
      ),
    );
    expect(checkout.result.status).toBe(201);
    expect(checkout.result.body.changeYen).toBe(5000 - total);
    expect(checkout.ms).toBeLessThan(FAST_MS);
  });
});

describe("Redis unavailable: protections are not bypassed", () => {
  let h: Harness;
  let f: TenantFixture;
  beforeAll(async () => {
    h = await createHarness({
      redis: unreachableRedis(),
      limits: { loginPerIp: { points: 3, durationSeconds: 60 } },
    });
    f = await h.fixture();
  });
  afterAll(async () => h.close());

  it("login rate limit still applies (in-memory insurance limiter)", async () => {
    const attempt = () =>
      request(h.app)
        .post("/api/v1/auth/login")
        .set("Origin", ORIGIN)
        .send({ email: f.users.owner.email, password: "wrong-password-0000" });
    for (let i = 0; i < 3; i++) expect((await attempt()).status).toBe(401);
    const limited = await attempt();
    expect(limited.status).toBe(429);
    expect(limited.body.error.code).toBe("rate_limited");
  });
});
