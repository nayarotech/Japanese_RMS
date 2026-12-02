/**
 * Restaurant provisioning (audit B-02, A-7): one authorised platform operation creates tenant, first branch, default
 * tax rates, All-Day menu, subscription on an approved plan and a pending owner invitation, atomically and
 * idempotently, with platform audit events. Real PostgreSQL as rp_platform.
 */
import { randomUUID } from "node:crypto";
import { sql } from "kysely";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  ProvisionRestaurantInput,
  provisionRestaurant,
} from "../../src/modules/platform-admin/application/provisioning.js";
import { authenticatePlatform } from "../../src/modules/platform-admin/application/auth.js";
import { resolveEntitlements } from "../../src/modules/entitlements/index.js";
import { type Harness, createHarness } from "../helpers/harness.js";
import {
  type OperatorClient,
  type TestOperator,
  createPlatformBrand,
  reauth,
  restaurantInput,
  setupOperator,
  signInOperator,
} from "../helpers/platform.js";

let h: Harness;
let brandId: string;
let ops: TestOperator;
let ops2: TestOperator;
let opsClient: OperatorClient;

beforeAll(async () => {
  h = await createHarness({ platform: true });
  brandId = await createPlatformBrand(h);
  ops = await setupOperator(h, "operations_admin");
  ops2 = await setupOperator(h, "operations_admin");
  opsClient = await signInOperator(h, ops);
});
afterAll(async () => h.close());

const asTenantMigrator = <T>(tenantId: string, fn: (tx: typeof h.migratorDb) => Promise<T>) =>
  h.migratorDb.transaction().execute(async (tx) => {
    await sql`SELECT set_config('app.tenant_id', ${tenantId}, true)`.execute(tx);
    return fn(tx);
  });

/**
 * Counts everything a provisioning run creates, across ALL tenants (to prove rollbacks leave nothing). Uses the
 * test superuser: no application role can see every tenant's tax rates and menus, by design.
 */
async function totals() {
  const client = new pg.Client({
    host: process.env["POSTGRES_HOST"],
    port: Number(process.env["POSTGRES_PORT"] ?? 5432),
    database: process.env["POSTGRES_DB"],
    user: process.env["POSTGRES_SUPERUSER"],
    password: process.env["POSTGRES_SUPERUSER_PASSWORD"],
  });
  await client.connect();
  try {
    const r = await client.query<Record<string, string>>(`
      SELECT (SELECT count(*) FROM app.tenants) AS tenants,
             (SELECT count(*) FROM app.locations) AS locations,
             (SELECT count(*) FROM app.subscriptions) AS subscriptions,
             (SELECT count(*) FROM app.tax_rates) AS tax_rates,
             (SELECT count(*) FROM app.menus) AS menus,
             (SELECT count(*) FROM app.user_invitations) AS invitations,
             (SELECT count(*) FROM app.platform_audit_events) AS audit,
             (SELECT count(*) FROM app.platform_idempotency_records) AS idempotency`);
    return r.rows[0];
  } finally {
    await client.end();
  }
}

const provision = (body: object, key = randomUUID(), client = opsClient) =>
  client.post("/restaurants", body, { "Idempotency-Key": key });

describe("successful provisioning", () => {
  let res: Awaited<ReturnType<typeof provision>>;
  let input: ReturnType<typeof restaurantInput>;
  beforeAll(async () => {
    input = restaurantInput(brandId, { planCode: "standard" });
    res = await provision(input);
  });

  it("returns the new ids and a one-time activation link", () => {
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body).toMatchObject({
      tenantId: expect.any(String),
      locationId: expect.any(String),
      subscriptionId: expect.any(String),
      planCode: "standard",
      invitation: { email: input.owner.email, role: "owner", activationUrl: expect.any(String) },
    });
    // Token in the fragment only: never sent to a server by browsers.
    expect(res.body.invitation.activationUrl).toMatch(
      /^http:\/\/localhost:3000\/invite#[A-Za-z0-9_-]{43}$/,
    );
  });

  it("creates the tenant with its profile and brand", async () => {
    const t = await asTenantMigrator(res.body.tenantId, (tx) =>
      tx
        .selectFrom("tenants")
        .selectAll()
        .where("id", "=", res.body.tenantId)
        .executeTakeFirstOrThrow(),
    );
    expect(t).toMatchObject({
      name: input.restaurant.name,
      legal_name: input.restaurant.legalName,
      contact_name: input.restaurant.contactName,
      status: "active",
      brand_id: brandId,
      created_by_operator_id: ops.id,
    });
  });

  it("creates the branch, default tax rates (10% / 8%) and the default All-Day menu", async () => {
    const { tenantId, locationId } = res.body as { tenantId: string; locationId: string };
    const [loc, rates, menus] = await asTenantMigrator(tenantId, (tx) =>
      Promise.all([
        tx
          .selectFrom("locations")
          .selectAll()
          .where("id", "=", locationId)
          .executeTakeFirstOrThrow(),
        tx
          .selectFrom("tax_rates")
          .select(["code", "rate_bp"])
          .where("location_id", "=", locationId)
          .orderBy("code")
          .execute(),
        tx.selectFrom("menus").selectAll().where("location_id", "=", locationId).execute(),
      ]),
    );
    expect(loc).toMatchObject({
      tenant_id: tenantId,
      name: "本店",
      address: input.branch.address,
      time_zone: "Asia/Tokyo",
      prices_include_tax: true,
    });
    expect(rates).toEqual([
      { code: "reduced", rate_bp: 800 },
      { code: "standard", rate_bp: 1000 },
    ]);
    expect(menus).toHaveLength(1);
    expect(menus[0]).toMatchObject({
      name_ja: "終日メニュー",
      menu_type: "all_day",
      availability_mode: "operating_hours",
      is_active: true,
    });
  });

  it("assigns the selected plan from the migrated catalogue; entitlements resolve for the branch", async () => {
    const ent = await h.asTenant(res.body.tenantId, (tx) =>
      resolveEntitlements(tx, res.body.locationId),
    );
    expect(ent.planCode).toBe("standard");
    expect(ent.status).toBe("active");
    expect([...ent.features].sort()).toEqual(
      [
        "cash_checkout",
        "delivery_management",
        "dine_in_pos",
        "kitchen_workflow",
        "online_ordering",
        "pickup_ordering",
        "table_management",
        "table_qr_ordering",
      ].sort(),
    );
    const basic = await provision(restaurantInput(brandId, { planCode: "basic" }));
    const basicEnt = await h.asTenant(basic.body.tenantId, (tx) =>
      resolveEntitlements(tx, basic.body.locationId),
    );
    expect(basicEnt.features.has("online_ordering")).toBe(false);
    expect(basicEnt.features.has("dine_in_pos")).toBe(true);
  });

  it("creates one pending owner invitation, storing only the token hash", async () => {
    const rows = await h.migratorDb
      .selectFrom("user_invitations")
      .selectAll()
      .where("tenant_id", "=", res.body.tenantId)
      .execute();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      location_id: res.body.locationId,
      email: input.owner.email,
      role: "owner",
      issued_by_kind: "platform",
      issued_by_id: ops.id,
      accepted_at: null,
      revoked_at: null,
    });
    const token = (res.body.invitation.activationUrl as string).split("#")[1]!;
    expect(JSON.stringify(rows)).not.toContain(token);
    const ttlHours = (rows[0]!.expires_at.getTime() - Date.now()) / 3_600_000;
    expect(ttlHours).toBeGreaterThan(71);
    expect(ttlHours).toBeLessThanOrEqual(72);
  });

  it("writes one platform audit event per entity, without the token or link", async () => {
    const rows = await h.migratorDb
      .selectFrom("platform_audit_events")
      .select(["action", "operator_id", "actor_type", "tenant_id", "after", "request_id"])
      .where("tenant_id", "=", res.body.tenantId)
      .orderBy("id") // uuidv7: insertion order (all rows share the transaction timestamp)
      .execute();
    expect(rows.map((r) => r.action)).toEqual([
      "platform.restaurant.created",
      "platform.branch.created",
      "platform.subscription.assigned",
      "platform.invitation.issued",
    ]);
    for (const r of rows) {
      expect(r).toMatchObject({ operator_id: ops.id, actor_type: "operator" });
      expect(r.request_id).toBeTruthy();
    }
    const text = JSON.stringify(rows);
    expect(text).not.toContain(res.body.invitation.activationUrl.split("#")[1]);
    expect(text).not.toContain("/invite#");
  });

  it("the restaurant appears in the platform list and detail without secrets", async () => {
    const list = await opsClient.get(`/restaurants?q=${encodeURIComponent(input.restaurant.name)}`);
    expect(list.status).toBe(200);
    expect(list.body.restaurants).toHaveLength(1);
    expect(list.body.restaurants[0].branches[0]).toMatchObject({
      plan: "standard",
      subscriptionStatus: "active",
    });
    const detail = await opsClient.get(`/restaurants/${res.body.tenantId}`);
    expect(detail.status).toBe(200);
    expect(detail.body.invitations[0]).toMatchObject({
      status: "pending",
      email: input.owner.email,
    });
    expect(detail.body.branches[0].effectiveFeatures).toContain("online_ordering");
    const text = JSON.stringify(detail.body);
    expect(text).not.toContain("token");
    expect(text).not.toContain("/invite#");
  });
});

describe("atomicity: a failure at any step leaves nothing behind", () => {
  it.each(["tenant", "location", "tax_rates", "menu", "subscription", "invitation"])(
    "failure after %s rolls everything back",
    async (step) => {
      const before = await totals();
      const ctx = await authenticatePlatform(h.deps, opsClient.cookie.split("=")[1], {
        ip: null,
        userAgent: null,
        requestId: "fault-test",
      });
      // Same validation as the HTTP route and the CLI (defaults applied).
      const input = ProvisionRestaurantInput.parse(restaurantInput(brandId));
      await expect(
        provisionRestaurant(h.deps, ctx!, input, randomUUID(), (s) => {
          if (s === step) throw new Error(`injected failure after ${s}`);
        }),
      ).rejects.toThrow(/injected failure/);
      expect(await totals()).toEqual(before);
    },
  );

  it("a database-level failure (unknown brand) also leaves nothing", async () => {
    const before = await totals();
    const res = await provision(restaurantInput(randomUUID()));
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe("brand_not_found");
    expect(await totals()).toEqual(before);
  });
});

describe("idempotency", () => {
  it("a retry with the same key returns the same restaurant and never repeats the link", async () => {
    const input = restaurantInput(brandId);
    const key = randomUUID();
    const first = await provision(input, key);
    const before = await totals();
    const retry = await provision(input, key);
    expect(retry.status).toBe(201);
    expect(retry.headers["idempotent-replayed"]).toBe("true");
    expect(retry.body.tenantId).toBe(first.body.tenantId);
    expect(retry.body.invitation.invitationId).toBe(first.body.invitation.invitationId);
    expect(retry.body.invitation.activationUrl).toBeNull();
    expect(await totals()).toEqual(before);
    const stored = await h.migratorDb
      .selectFrom("platform_idempotency_records")
      .select("response_body")
      .where("key", "=", key)
      .executeTakeFirstOrThrow();
    expect(JSON.stringify(stored.response_body)).not.toContain("/invite#");
  });

  it("concurrent duplicate submissions create exactly one restaurant", async () => {
    const input = restaurantInput(brandId);
    const key = randomUUID();
    const results = await Promise.all([1, 2, 3, 4].map(() => provision(input, key)));
    const ok = results.filter((r) => r.status === 201);
    expect(ok.length).toBeGreaterThanOrEqual(1);
    for (const r of results) expect([201, 409]).toContain(r.status);
    expect(new Set(ok.map((r) => r.body.tenantId)).size).toBe(1);
    const count = await h.migratorDb
      .selectFrom("platform_audit_events")
      .select((eb) => eb.fn.countAll<string>().as("n"))
      .where("action", "=", "platform.restaurant.created")
      .where("tenant_id", "=", ok[0]!.body.tenantId)
      .executeTakeFirstOrThrow();
    expect(count.n).toBe("1");
  });

  it("the same key with a different body is refused", async () => {
    const key = randomUUID();
    await provision(restaurantInput(brandId), key);
    const other = await provision(restaurantInput(brandId), key);
    expect(other.status).toBe(409);
    expect(other.body.error.code).toBe("idempotency_key_reused");
  });

  it("keys are per operator: another operator's identical key is a separate request", async () => {
    const key = randomUUID();
    const input = restaurantInput(brandId);
    const a = await provision(input, key);
    const other = await signInOperator(h, ops2);
    const b = await provision(input, key, other);
    expect(b.status).toBe(201);
    expect(b.body.tenantId).not.toBe(a.body.tenantId);
  });

  it("an Idempotency-Key is required", async () => {
    const res = await opsClient.post("/restaurants", restaurantInput(brandId));
    expect(res.status).toBe(400);
  });
});

describe("validation and plan restrictions", () => {
  it.each([
    ["premium (unapproved)", { subscription: { planCode: "premium" } }],
    ["an unknown plan", { subscription: { planCode: "enterprise" } }],
    ["an unknown time zone", { branch: { name: "x", timeZone: "Mars/Olympus" } }],
    ["an invalid owner email", { owner: { email: "not-an-email" } }],
    ["unknown fields", { restaurant: { name: "x", hotPepperId: "123" } }],
    [
      "end before start",
      {
        subscription: {
          planCode: "basic",
          startsAt: "2027-01-02T00:00:00+09:00",
          endsAt: "2027-01-01T00:00:00+09:00",
        },
      },
    ],
  ])("refuses %s", async (_name, change) => {
    const res = await provision({ ...restaurantInput(brandId), ...change });
    expect(res.status, JSON.stringify(res.body)).toBe(400);
  });

  it("refuses a missing brand choice when several brands exist", async () => {
    await createPlatformBrand(h); // a second brand
    const noBrand: Partial<ReturnType<typeof restaurantInput>> = restaurantInput(brandId);
    delete noBrand.brandId;
    const res = await provision(noBrand);
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe("brand_required");
  });

  it("a trial with an end date is stored as given", async () => {
    const input = {
      ...restaurantInput(brandId),
      subscription: { planCode: "basic", status: "trial", endsAt: "2099-01-31T23:59:59+09:00" },
    };
    const res = await provision(input);
    expect(res.status).toBe(201);
    const sub = await asTenantMigrator(res.body.tenantId, (tx) =>
      tx
        .selectFrom("subscriptions")
        .selectAll()
        .where("id", "=", res.body.subscriptionId)
        .executeTakeFirstOrThrow(),
    );
    expect(sub.status).toBe("trial");
    expect(sub.ends_at?.toISOString()).toBe("2099-01-31T14:59:59.000Z");
  });
});

describe("additional branches and plan changes", () => {
  it("adds a branch with its own subscription and owner invitation (idempotent)", async () => {
    const r = await provision(restaurantInput(brandId));
    const body = {
      branch: { name: "渋谷店", timeZone: "Asia/Tokyo" },
      subscription: { planCode: "standard" },
      owner: { email: `branch-owner-${randomUUID().slice(0, 6)}@restaurant.example.test` },
    };
    const key = randomUUID();
    const res = await opsClient.post(`/restaurants/${r.body.tenantId}/branches`, body, {
      "Idempotency-Key": key,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.tenantId).toBe(r.body.tenantId);
    expect(res.body.locationId).not.toBe(r.body.locationId);
    expect(res.body.invitation.activationUrl).toMatch(/\/invite#/);
    const replay = await opsClient.post(`/restaurants/${r.body.tenantId}/branches`, body, {
      "Idempotency-Key": key,
    });
    expect(replay.body.locationId).toBe(res.body.locationId);
    const ents = await h.asTenant(r.body.tenantId, (tx) =>
      Promise.all([
        resolveEntitlements(tx, r.body.locationId),
        resolveEntitlements(tx, res.body.locationId),
      ]),
    );
    expect(ents.map((e) => e.planCode)).toEqual(["basic", "standard"]);
  });

  it("refuses a branch for an unknown restaurant", async () => {
    const res = await opsClient.post(
      `/restaurants/${randomUUID()}/branches`,
      { branch: { name: "x" }, subscription: { planCode: "basic" } },
      { "Idempotency-Key": randomUUID() },
    );
    expect(res.status).toBe(404);
  });

  it("a plan change needs step-up, keeps history, and switches entitlements", async () => {
    const r = await provision(restaurantInput(brandId, { planCode: "basic" }));
    const op = await setupOperator(h, "operations_admin");
    const client = await signInOperator(h, op);
    // Login counts as a fresh authentication; make it stale to prove the step-up requirement.
    await h.migratorDb
      .updateTable("platform_sessions")
      .set({ reauth_at: new Date(Date.now() - 11 * 60_000) })
      .where("operator_id", "=", op.id)
      .execute();
    const stale = await client.post(`/branches/${r.body.locationId}/subscription`, {
      planCode: "standard",
    });
    expect(stale.status).toBe(403);
    expect(stale.body.error.code).toBe("reauth_required");
    await reauth(h, op, client);
    const changed = await client.post(`/branches/${r.body.locationId}/subscription`, {
      planCode: "standard",
      note: "Upgrade requested by owner",
    });
    expect(changed.status, JSON.stringify(changed.body)).toBe(201);
    const subs = await asTenantMigrator(r.body.tenantId, (tx) =>
      tx
        .selectFrom("subscriptions")
        .select(["status", "ends_at"])
        .where("location_id", "=", r.body.locationId)
        .orderBy("created_at")
        .execute(),
    );
    expect(subs.map((s) => s.status)).toEqual(["cancelled", "active"]);
    expect(subs[0]?.ends_at).not.toBeNull();
    const ent = await h.asTenant(r.body.tenantId, (tx) =>
      resolveEntitlements(tx, r.body.locationId),
    );
    expect(ent.planCode).toBe("standard");
    const audit = await h.migratorDb
      .selectFrom("platform_audit_events")
      .select(["before", "after", "reason"])
      .where("action", "=", "platform.subscription.changed")
      .where("location_id", "=", r.body.locationId)
      .executeTakeFirstOrThrow();
    expect(audit.before).toMatchObject({ planCode: "basic" });
    expect(audit.after).toMatchObject({ planCode: "standard" });
    expect(audit.reason).toBe("Upgrade requested by owner");
  });
});
