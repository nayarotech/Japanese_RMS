/**
 * Phase 2B platform APIs behind the FORRES Admin UI: dashboard aggregates, paginated restaurant list, profile edits
 * with optimistic concurrency, restaurant-scoped owner access, branch-subscription suspension, invitation listing and
 * audit filters. Real PostgreSQL (rp_platform) and Redis.
 */
import { randomUUID } from "node:crypto";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loginStaff } from "../helpers/clients.js";
import { type Harness, ORIGIN, TEST_PASSWORD, createHarness } from "../helpers/harness.js";
import {
  type OperatorClient,
  type TestOperator,
  createPlatformBrand,
  reauth,
  restaurantInput,
  setupOperator,
  signInOperator,
  tokenOf,
} from "../helpers/platform.js";

let h: Harness;
let brandId: string;
let opsOp: TestOperator;
let ops: OperatorClient;
let support: OperatorClient;
const OWNER_PASSWORD = "owner-password-123456";

async function provision(over: Parameters<typeof restaurantInput>[1] = {}) {
  const input = restaurantInput(brandId, over);
  const res = await ops.post("/restaurants", input, { "Idempotency-Key": randomUUID() });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return {
    input,
    tenantId: res.body.tenantId as string,
    locationId: res.body.locationId as string,
    subscriptionId: res.body.subscriptionId as string,
    token: tokenOf(res.body.invitation.activationUrl as string),
  };
}
const accept = (token: string, password = OWNER_PASSWORD) =>
  request(h.app)
    .post("/api/v1/public/invitations/accept")
    .set("Origin", ORIGIN)
    .send({ token, password });
const userIdOf = async (email: string) =>
  (
    await h.migratorDb
      .selectFrom("users")
      .select("id")
      .where("email", "=", email)
      .executeTakeFirstOrThrow()
  ).id;
/** Simulates the 10-minute step-up window having passed. */
const staleReauth = (op: TestOperator) =>
  h.migratorDb
    .updateTable("platform_sessions")
    .set({ reauth_at: new Date(Date.now() - 11 * 60_000) })
    .where("operator_id", "=", op.id)
    .execute();

beforeAll(async () => {
  h = await createHarness({ platform: true });
  brandId = await createPlatformBrand(h);
  opsOp = await setupOperator(h, "operations_admin");
  ops = await signInOperator(h, opsOp);
  support = await signInOperator(h, await setupOperator(h, "support"));
});
afterAll(async () => h.close());

describe("dashboard aggregates", () => {
  it("counts restaurants, branches by plan, suspensions and invitations from real rows", async () => {
    const before = (await ops.get("/dashboard")).body;
    const a = await provision({ planCode: "basic" });
    const b = await provision({ planCode: "standard" });
    await reauth(h, opsOp, ops);
    const name = (await ops.get(`/restaurants/${b.tenantId}`)).body.name as string;
    expect(
      (
        await ops.post(`/restaurants/${b.tenantId}/suspend`, {
          reason: "dashboard test",
          confirmName: name,
        })
      ).status,
    ).toBe(200);
    expect(
      (await ops.post(`/subscriptions/${a.subscriptionId}/suspend`, { reason: "dashboard test" }))
        .status,
    ).toBe(200);
    const after = (await ops.get("/dashboard")).body;
    expect(after.restaurants.total - before.restaurants.total).toBe(2);
    expect(after.restaurants.active - before.restaurants.active).toBe(1);
    expect(after.restaurants.suspended - before.restaurants.suspended).toBe(1);
    expect(after.branches.total - before.branches.total).toBe(2);
    expect(after.branches.byPlan.basic - before.branches.byPlan.basic).toBe(1);
    expect(after.branches.byPlan.standard - before.branches.byPlan.standard).toBe(1);
    expect(after.branches.subscriptionSuspended - before.branches.subscriptionSuspended).toBe(1);
    expect(after.invitations.pending - before.invitations.pending).toBe(2);
    expect(after.recentActivity.length).toBeLessThanOrEqual(10);
    expect(after.recentActivity[0].action).toBe("platform.subscription.suspended");
    // No invented metrics.
    expect(JSON.stringify(after)).not.toMatch(/revenue|mrr|sales|orders/i);
  });

  it("is readable by Support and not by a restaurant session", async () => {
    expect((await support.get("/dashboard")).status).toBe(200);
    const f = await h.fixture();
    const owner = await loginStaff(h.app, f.users.owner.email, TEST_PASSWORD);
    const res = await request(h.app)
      .get("/api/v1/platform/dashboard")
      .set("Host", "admin.test")
      .set("Cookie", owner.cookie);
    expect(res.status).toBe(401);
  });
});

describe("restaurant list: server-side search, filters, sorting, pagination", () => {
  let tag: string;
  beforeAll(async () => {
    tag = `LIST-${randomUUID().slice(0, 6)}`;
    for (const [i, plan] of (["basic", "standard", "basic"] as const).entries())
      await provision({ planCode: plan, name: `${tag} ${String.fromCharCode(67 - i)}` });
  });

  it("paginates disjoint pages with a stable total", async () => {
    const p1 = (await ops.get(`/restaurants?q=${tag}&pageSize=2&page=1&sort=name_asc`)).body;
    const p2 = (await ops.get(`/restaurants?q=${tag}&pageSize=2&page=2&sort=name_asc`)).body;
    expect(p1.total).toBe(3);
    expect(p1.restaurants).toHaveLength(2);
    expect(p2.restaurants).toHaveLength(1);
    const names = [...p1.restaurants, ...p2.restaurants].map((r: { name: string }) => r.name);
    expect(names).toEqual([`${tag} A`, `${tag} B`, `${tag} C`]);
  });

  it("filters by plan and status, sorts both ways", async () => {
    const basic = (await ops.get(`/restaurants?q=${tag}&plan=basic`)).body;
    expect(basic.total).toBe(2);
    const desc = (await ops.get(`/restaurants?q=${tag}&sort=name_desc`)).body;
    expect(desc.restaurants[0].name).toBe(`${tag} C`);
    const suspended = (await ops.get(`/restaurants?q=${tag}&status=suspended`)).body;
    expect(suspended.total).toBe(0);
  });

  it("finds a restaurant by owner email and by exact id, and reports onboarding state", async () => {
    const r = await provision();
    const byEmail = (await ops.get(`/restaurants?q=${encodeURIComponent(r.input.owner.email)}`))
      .body;
    expect(byEmail.restaurants.map((x: { id: string }) => x.id)).toEqual([r.tenantId]);
    expect(byEmail.restaurants[0]).toMatchObject({ pendingInvitations: 1, owners: { active: 0 } });
    await accept(r.token);
    const byId = (await ops.get(`/restaurants?q=${r.tenantId}`)).body;
    expect(byId.restaurants[0]).toMatchObject({
      id: r.tenantId,
      pendingInvitations: 0,
      owners: { active: 1 },
    });
  });

  it("bounds page size and rejects unknown filters", async () => {
    expect((await ops.get("/restaurants?pageSize=101")).status).toBe(400);
    expect((await ops.get("/restaurants?plan=premium")).status).toBe(400);
    expect((await ops.get("/restaurants?sort=random")).status).toBe(400);
  });
});

describe("restaurant profile edit (optimistic concurrency)", () => {
  it("updates allowed fields, increments the version and audits only what changed", async () => {
    const r = await provision();
    const detail = (await ops.get(`/restaurants/${r.tenantId}`)).body;
    const res = await request(h.app)
      .patch(`/api/v1/platform/restaurants/${r.tenantId}`)
      .set("Host", "admin.test")
      .set("Origin", "http://admin.test")
      .set("Cookie", ops.cookie)
      .set("X-CSRF-Token", ops.csrf)
      .send({
        version: detail.version,
        name: "新しい店名",
        contactPhone: "03-1234-5678",
        legalName: null,
      });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toEqual({
      version: (detail.version as number) + 1,
      changed: ["name", "legalName", "contactPhone"],
    });
    const after = (await ops.get(`/restaurants/${r.tenantId}`)).body;
    expect(after).toMatchObject({
      name: "新しい店名",
      legalName: null,
      contact: { phone: "03-1234-5678" },
    });
    const audit = await h.migratorDb
      .selectFrom("platform_audit_events")
      .select(["before", "after"])
      .where("action", "=", "platform.restaurant.updated")
      .where("tenant_id", "=", r.tenantId)
      .executeTakeFirstOrThrow();
    expect(Object.keys(audit.after ?? {}).sort()).toEqual(["contactPhone", "legalName", "name"]);
    expect(audit.before).toMatchObject({
      name: r.input.restaurant.name,
      legalName: r.input.restaurant.legalName,
    });
  });

  const patch = (client: OperatorClient, tenantId: string, body: object) =>
    request(h.app)
      .patch(`/api/v1/platform/restaurants/${tenantId}`)
      .set("Host", "admin.test")
      .set("Origin", "http://admin.test")
      .set("Cookie", client.cookie)
      .set("X-CSRF-Token", client.csrf)
      .send(body);

  it("refuses a stale version (no silent overwrite)", async () => {
    const r = await provision();
    const v = (await ops.get(`/restaurants/${r.tenantId}`)).body.version as number;
    expect((await patch(ops, r.tenantId, { version: v, notes: "first" })).status).toBe(200);
    const stale = await patch(ops, r.tenantId, { version: v, notes: "second" });
    expect(stale.status).toBe(409);
    expect(stale.body.error).toMatchObject({
      code: "version_conflict",
      details: { currentVersion: v + 1 },
    });
    expect((await ops.get(`/restaurants/${r.tenantId}`)).body.notes).toBe("first");
  });

  it("validates input, refuses unknown fields and Support", async () => {
    const r = await provision();
    const v = (await ops.get(`/restaurants/${r.tenantId}`)).body.version as number;
    expect((await patch(ops, r.tenantId, { version: v, contactEmail: "nope" })).status).toBe(400);
    expect((await patch(ops, r.tenantId, { version: v, name: "" })).status).toBe(400);
    expect((await patch(ops, r.tenantId, { version: v, status: "closed" })).status).toBe(400);
    expect((await patch(ops, r.tenantId, { version: v })).status).toBe(400);
    expect((await patch(support, r.tenantId, { version: v, notes: "x" })).status).toBe(403);
    expect((await patch(ops, randomUUID(), { version: 1, notes: "x" })).status).toBe(404);
  });
});

describe("owner access is restaurant-scoped (membership), not global", () => {
  it("disabling at restaurant A ends A access only; the same person keeps restaurant B; enabling restores A", async () => {
    const a = await provision();
    await accept(a.token);
    const b = await provision({ ownerEmail: a.input.owner.email });
    await accept(b.token, OWNER_PASSWORD); // existing account joins B
    const email = a.input.owner.email;
    const userId = await userIdOf(email);
    const atA = await loginStaff(h.app, email, OWNER_PASSWORD, { locationId: a.locationId });
    const atB = await loginStaff(h.app, email, OWNER_PASSWORD, { locationId: b.locationId });

    await staleReauth(opsOp);
    const needsStepUp = await ops.post(`/restaurants/${a.tenantId}/accounts/${userId}/disable`, {
      reason: "owner left",
    });
    expect(needsStepUp.status).toBe(403);
    expect(needsStepUp.body.error.code).toBe("reauth_required");

    await reauth(h, opsOp, ops);
    const off = await ops.post(`/restaurants/${a.tenantId}/accounts/${userId}/disable`, {
      reason: "owner left",
    });
    expect(off.status, JSON.stringify(off.body)).toBe(200);
    expect(off.body).toMatchObject({ changed: true, revokedSessions: 1 });

    expect((await atA.get("/floor/tables")).status).toBe(401);
    expect((await atB.get("/floor/tables")).status).toBe(200);
    const loginA = await request(h.app)
      .post("/api/v1/auth/login")
      .set("Origin", ORIGIN)
      .send({ email, password: OWNER_PASSWORD, locationId: a.locationId });
    expect(loginA.status).toBe(403);
    expect((await loginStaff(h.app, email, OWNER_PASSWORD)).me.location.id).toBe(b.locationId);
    const user = await h.migratorDb
      .selectFrom("users")
      .select("status")
      .where("id", "=", userId)
      .executeTakeFirstOrThrow();
    expect(user.status).toBe("active"); // the global account is untouched

    const detail = (await ops.get(`/restaurants/${a.tenantId}`)).body;
    expect(detail.owners[0]).toMatchObject({
      accessStatus: "disabled",
      disabledReason: "owner left",
    });

    const again = await ops.post(`/restaurants/${a.tenantId}/accounts/${userId}/disable`, {
      reason: "owner left",
    });
    expect(again.body.changed).toBe(false); // idempotent

    const on = await ops.post(`/restaurants/${a.tenantId}/accounts/${userId}/enable`, {
      reason: "returned",
    });
    expect(on.body.changed).toBe(true);
    const back = await loginStaff(h.app, email, OWNER_PASSWORD, { locationId: a.locationId });
    expect(back.me.role).toBe("owner");

    const audit = await h.migratorDb
      .selectFrom("platform_audit_events")
      .select(["action", "reason", "tenant_id"])
      .where("target_id", "=", userId)
      .where("action", "like", "platform.account.%")
      .orderBy("id")
      .execute();
    expect(audit.map((x) => x.action)).toEqual([
      "platform.account.disabled",
      "platform.account.enabled",
    ]);
    expect(audit.every((x) => x.tenant_id === a.tenantId)).toBe(true);
  });

  it("only owners of THAT restaurant can be managed; Support is refused", async () => {
    const a = await provision();
    const f = await h.fixture();
    await reauth(h, opsOp, ops);
    const notOwnerHere = await ops.post(
      `/restaurants/${a.tenantId}/accounts/${f.users.owner.id}/disable`,
      {
        reason: "wrong restaurant",
      },
    );
    expect(notOwnerHere.status).toBe(404);
    const staffMember = await ops.post(
      `/restaurants/${f.tenantId}/accounts/${f.users.cashier.id}/disable`,
      {
        reason: "not an owner",
      },
    );
    expect(staffMember.status).toBe(404);
    const bySupport = await support.post(
      `/restaurants/${f.tenantId}/accounts/${f.users.owner.id}/disable`,
      {
        reason: "support",
      },
    );
    expect(bySupport.status).toBe(403);
  });
});

describe("branch subscription suspension does not affect other branches", () => {
  it("suspends one branch's features only, keeps data and the restaurant active, restores the previous status", async () => {
    const r = await provision({ planCode: "standard" });
    await accept(r.token);
    const second = await ops.post(
      `/restaurants/${r.tenantId}/branches`,
      {
        branch: { name: "二号店" },
        subscription: { planCode: "basic", status: "trial" },
        owner: { email: r.input.owner.email },
      },
      { "Idempotency-Key": randomUUID() },
    );
    await accept(tokenOf(second.body.invitation.activationUrl as string));
    const secondSub = second.body.subscriptionId as string;

    await staleReauth(opsOp);
    expect(
      (await ops.post(`/subscriptions/${secondSub}/suspend`, { reason: "unpaid" })).status,
    ).toBe(403);
    await reauth(h, opsOp, ops);
    const s = await ops.post(`/subscriptions/${secondSub}/suspend`, { reason: "unpaid" });
    expect(s.status, JSON.stringify(s.body)).toBe(200);

    const atSecond = await loginStaff(h.app, r.input.owner.email, OWNER_PASSWORD, {
      locationId: second.body.locationId as string,
    });
    const denied = await atSecond.post("/tables", { name: "T-1", capacity: 2 });
    expect(denied.status).toBe(403);
    expect(denied.body.error.code).toBe("feature_not_entitled");
    const atFirst = await loginStaff(h.app, r.input.owner.email, OWNER_PASSWORD, {
      locationId: r.locationId,
    });
    expect((await atFirst.post("/tables", { name: "T-1", capacity: 2 })).status).toBe(201);

    const detail = (await ops.get(`/restaurants/${r.tenantId}`)).body;
    expect(detail.status).toBe("active"); // NOT a restaurant suspension
    const branch = detail.branches.find((x: { id: string }) => x.id === second.body.locationId);
    expect(branch).toMatchObject({ subscriptionStatus: "suspended", effectiveFeatures: [] });
    expect(branch.subscriptions[0]).toMatchObject({
      status: "suspended",
      suspendedReason: "unpaid",
    });

    expect(
      (await ops.post(`/subscriptions/${secondSub}/suspend`, { reason: "again" })).status,
    ).toBe(409);
    const re = await ops.post(`/subscriptions/${secondSub}/reactivate`, { reason: "paid" });
    expect(re.body).toMatchObject({ status: "trial" }); // a trial stays a trial
    expect((await atSecond.post("/tables", { name: "T-1", capacity: 2 })).status).toBe(201);
    expect(
      (await support.post(`/subscriptions/${secondSub}/suspend`, { reason: "x" })).status,
    ).toBe(403);
  });
});

describe("brands", () => {
  it("lists brands for the create-restaurant form (view permission, no write)", async () => {
    const res = await support.get("/brands");
    expect(res.status).toBe(200);
    expect(res.body.brands.map((b: { id: string }) => b.id)).toContain(brandId);
    expect(Object.keys(res.body.brands[0] as object).sort()).toEqual([
      "displayName",
      "id",
      "shortMark",
    ]);
  });
});

describe("invitation listing and audit filters", () => {
  it("lists invitations by status without any token or link", async () => {
    const r = await provision();
    const pending = (
      await support.get(`/invitations?status=pending&q=${encodeURIComponent(r.input.owner.email)}`)
    ).body;
    expect(pending.total).toBe(1);
    expect(pending.invitations[0]).toMatchObject({
      status: "pending",
      restaurantName: r.input.restaurant.name,
    });
    await accept(r.token);
    const accepted = (
      await support.get(`/invitations?status=accepted&q=${encodeURIComponent(r.input.owner.email)}`)
    ).body;
    expect(accepted.total).toBe(1);
    const text = JSON.stringify(accepted);
    expect(text).not.toMatch(/token|invite#/);
  });

  it("filters audit by restaurant, action prefix, outcome, operator and date; paginates; hides IPs", async () => {
    const r = await provision();
    const byTenant = (await ops.get(`/audit?tenantId=${r.tenantId}`)).body;
    expect(byTenant.events.map((e: { action: string }) => e.action)).toContain(
      "platform.restaurant.created",
    );
    expect(byTenant.events[0].operator.email).toBe(opsOp.email);
    const byAction = (await ops.get(`/audit?tenantId=${r.tenantId}&action=platform.invitation`))
      .body;
    expect(
      byAction.events.every((e: { action: string }) => e.action.startsWith("platform.invitation")),
    ).toBe(true);
    await support.post("/restaurants", restaurantInput(brandId), {
      "Idempotency-Key": randomUUID(),
    });
    const denied = (await ops.get("/audit?outcome=denied")).body;
    expect(denied.events.length).toBeGreaterThan(0);
    const page1 = (await ops.get(`/audit?operator=${encodeURIComponent(opsOp.email)}&pageSize=2`))
      .body;
    expect(page1.events).toHaveLength(2);
    expect(page1.hasMore).toBe(true);
    const future = (
      await ops.get(
        `/audit?from=${encodeURIComponent(new Date(Date.now() + 86_400_000).toISOString())}`,
      )
    ).body;
    expect(future.events).toHaveLength(0);
    expect(JSON.stringify(byTenant)).not.toMatch(/"ip"|user_agent|userAgent/);
    expect((await ops.get("/audit?action=DROP%20TABLE")).status).toBe(400);
  });
});
