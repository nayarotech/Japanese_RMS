/**
 * Production plan catalogue migration (audit B-01, migration 2026120101_plan_catalogue).
 *
 * - A brand-new database gets exactly the approved plans (Basic, Standard) and their feature rows.
 * - Every shipped feature key exists in FEATURE_REGISTRY; nothing unimplemented (e.g. Hot Pepper) is granted.
 * - Re-running is a no-op; plans that already have versions keep their history untouched.
 * - Entitlement resolution grants the plan's features and denies unavailable/suspended/expired subscriptions.
 */
import { randomUUID } from "node:crypto";
import { Kysely, PostgresDialect, sql } from "kysely";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { recreateDatabase } from "../../src/infrastructure/database/bootstrap.js";
import type { TenantFixture } from "../../src/infrastructure/database/fixtures.js";
import {
  CATALOGUE_DINE_IN_FEATURES,
  CATALOGUE_ONLINE_FEATURES,
  PLAN_CATALOGUE,
  up as planCatalogueUp,
} from "../../src/infrastructure/database/migrations/2026120101_plan_catalogue.js";
import { migrateToLatest } from "../../src/infrastructure/database/migrator.js";
import type { Database } from "../../src/infrastructure/database/schema.js";
import { FEATURE_REGISTRY, resolveEntitlements } from "../../src/modules/entitlements/index.js";
import { type Harness, createHarness } from "../helpers/harness.js";

const env = (k: string) => {
  const v = process.env[k];
  if (!v) throw new Error(`${k} is required`);
  return v;
};

interface CatalogueRow {
  code: string;
  name: string;
  version: number;
  features: string[];
}

async function readCatalogue(db: Kysely<Database>): Promise<CatalogueRow[]> {
  const rows = await db
    .selectFrom("plans as p")
    .innerJoin("plan_versions as v", "v.plan_id", "p.id")
    .leftJoin("plan_version_features as f", "f.plan_version_id", "v.id")
    .select(["p.code", "p.name", "v.version", "f.feature_key"])
    .orderBy("p.code")
    .orderBy("v.version")
    .orderBy("f.feature_key")
    .execute();
  const out = new Map<string, CatalogueRow>();
  for (const r of rows) {
    const key = `${r.code}@${String(r.version)}`;
    const row = out.get(key) ?? { code: r.code, name: r.name, version: r.version, features: [] };
    if (r.feature_key) row.features.push(r.feature_key);
    out.set(key, row);
  }
  return [...out.values()];
}

const EXPECTED: CatalogueRow[] = [
  { code: "basic", name: "Basic", version: 1, features: [...CATALOGUE_DINE_IN_FEATURES].sort() },
  {
    code: "standard",
    name: "Standard",
    version: 1,
    features: [...CATALOGUE_DINE_IN_FEATURES, ...CATALOGUE_ONLINE_FEATURES].sort(),
  },
];

describe("catalogue contents (static checks)", () => {
  it("every shipped feature key exists in FEATURE_REGISTRY", () => {
    const registry = new Set<string>(FEATURE_REGISTRY);
    for (const plan of PLAN_CATALOGUE)
      for (const key of plan.features) expect(registry.has(key), `${plan.code}:${key}`).toBe(true);
  });

  it("ships Basic and Standard only: no Premium (unapproved) and no deferred integrations", () => {
    expect(PLAN_CATALOGUE.map((p) => p.code)).toEqual(["basic", "standard"]);
    const all = PLAN_CATALOGUE.flatMap((p) => p.features);
    expect(all.some((k) => /hot_?pepper|premium|integration/i.test(k))).toBe(false);
  });

  it("Basic = dine-in; Standard = Basic + online ordering, pickup and delivery", () => {
    const [basic, standard] = PLAN_CATALOGUE;
    expect([...basic!.features].sort()).toEqual(
      [
        "cash_checkout",
        "dine_in_pos",
        "kitchen_workflow",
        "table_management",
        "table_qr_ordering",
      ].sort(),
    );
    expect(standard!.features).toEqual(expect.arrayContaining([...basic!.features]));
    expect(standard!.features.filter((k) => !basic!.features.includes(k)).sort()).toEqual(
      ["delivery_management", "online_ordering", "pickup_ordering"].sort(),
    );
  });

  it("every implemented feature is sold in at least one plan", () => {
    const sold = new Set(PLAN_CATALOGUE.flatMap((p) => p.features));
    for (const key of FEATURE_REGISTRY) expect(sold.has(key), key).toBe(true);
  });
});

describe("migration on a brand-new database", () => {
  const database = `${process.env["POSTGRES_DB"] ?? "restaurant_platform_test"}_catalogue`.replace(
    /_test_test/,
    "_test",
  );
  let db: Kysely<Database>;
  const migrator = {
    host: env("POSTGRES_HOST"),
    port: Number(process.env["POSTGRES_PORT"] ?? 5432),
    database,
    user: env("DATABASE_MIGRATOR_USER"),
    password: env("DATABASE_MIGRATOR_PASSWORD"),
  };

  beforeAll(async () => {
    await recreateDatabase({
      host: migrator.host,
      port: migrator.port,
      database,
      superuser: { user: env("POSTGRES_SUPERUSER"), password: env("POSTGRES_SUPERUSER_PASSWORD") },
      migrator: { user: migrator.user, password: migrator.password },
    });
    db = new Kysely<Database>({
      dialect: new PostgresDialect({ pool: new pg.Pool({ ...migrator, max: 1 }) }),
    });
  });
  afterAll(async () => {
    await db.destroy();
    const admin = new pg.Client({
      host: migrator.host,
      port: migrator.port,
      database: "postgres",
      user: env("POSTGRES_SUPERUSER"),
      password: env("POSTGRES_SUPERUSER_PASSWORD"),
    });
    await admin.connect();
    await admin.query(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`);
    await admin.end();
  });

  it("contains exactly the approved plans and feature rows", async () => {
    expect(await readCatalogue(db)).toEqual(EXPECTED);
    const counts = await sql<{ plans: string; versions: string; features: string }>`
      SELECT (SELECT count(*) FROM app.plans) AS plans,
             (SELECT count(*) FROM app.plan_versions) AS versions,
             (SELECT count(*) FROM app.plan_version_features) AS features`.execute(db);
    expect(counts.rows[0]).toEqual({ plans: "2", versions: "2", features: "13" });
  });

  it("a second migration run has nothing to apply and changes nothing", async () => {
    expect(
      await migrateToLatest({ ...migrator, host: migrator.host, port: migrator.port }),
    ).toEqual([]);
    expect(await readCatalogue(db)).toEqual(EXPECTED);
  });

  it("re-running the migration body is idempotent (no duplicate plans, versions or features)", async () => {
    await planCatalogueUp(db as unknown as Kysely<unknown>);
    await planCatalogueUp(db as unknown as Kysely<unknown>);
    expect(await readCatalogue(db)).toEqual(EXPECTED);
  });

  it("existing plan history is never rewritten", async () => {
    // Simulate a database where `standard` already existed with its own history (e.g. seeded earlier) and a
    // later version: the migration must not add or change versions or features of an existing plan.
    class Rollback extends Error {}
    await expect(
      db.transaction().execute(async (tx) => {
        await sql`DELETE FROM app.plan_version_features`.execute(tx);
        await sql`DELETE FROM app.plan_versions`.execute(tx);
        await sql`DELETE FROM app.plans`.execute(tx);
        const plan = await sql<{ id: string }>`
          INSERT INTO app.plans (code, name) VALUES ('standard', 'Standard (legacy name)') RETURNING id`.execute(
          tx,
        );
        const planId = plan.rows[0]!.id;
        const v = await sql<{ id: string }>`
          INSERT INTO app.plan_versions (plan_id, version) VALUES (${planId}, 3) RETURNING id`.execute(
          tx,
        );
        await sql`INSERT INTO app.plan_version_features (plan_version_id, feature_key)
                  VALUES (${v.rows[0]!.id}, 'dine_in_pos')`.execute(tx);

        await planCatalogueUp(tx as unknown as Kysely<unknown>);

        const after = await readCatalogue(tx);
        expect(after).toEqual([
          // Missing plan created from the catalogue ...
          { code: "basic", name: "Basic", version: 1, features: EXPECTED[0]!.features },
          // ... existing plan, its name and its history left exactly as they were.
          {
            code: "standard",
            name: "Standard (legacy name)",
            version: 3,
            features: ["dine_in_pos"],
          },
        ]);
        throw new Rollback();
      }),
    ).rejects.toBeInstanceOf(Rollback);
    expect(await readCatalogue(db)).toEqual(EXPECTED);
  });
});

describe("entitlement resolution against the migrated catalogue", () => {
  let h: Harness;
  const fixtures: Record<string, TenantFixture> = {};

  /** Writes as the migrator under the tenant's RLS context (FORCE RLS applies to the table owner too). */
  const asMigrator = (tenantId: string, fn: (tx: Kysely<Database>) => Promise<unknown>) =>
    h.migratorDb.transaction().execute(async (tx) => {
      await sql`SELECT set_config('app.tenant_id', ${tenantId}, true)`.execute(tx);
      await fn(tx);
    });
  const resolve = (f: TenantFixture) =>
    h.asTenant(f.tenantId, (tx) => resolveEntitlements(tx, f.locationId));

  beforeAll(async () => {
    h = await createHarness();
    for (const [name, opts] of [
      ["basic", { planCode: "basic" }],
      ["standard", { planCode: "standard" }],
      ["trial", { planCode: "basic", subscriptionStatus: "trial" }],
      ["pastDue", { planCode: "basic", subscriptionStatus: "past_due" }],
      ["suspended", { planCode: "standard", subscriptionStatus: "suspended" }],
      ["cancelled", { planCode: "standard", subscriptionStatus: "cancelled" }],
      ["expired", { planCode: "standard", subscriptionStatus: "expired" }],
      ["ended", { planCode: "standard" }],
      ["future", { planCode: "standard" }],
      ["override", { planCode: "basic" }],
    ] as const)
      fixtures[name] = await h.fixture(opts);
    await asMigrator(fixtures["ended"]!.tenantId, (tx) =>
      tx
        .updateTable("subscriptions")
        .set({ ends_at: new Date(Date.now() - 60_000) })
        .where("location_id", "=", fixtures["ended"]!.locationId)
        .execute(),
    );
    await asMigrator(fixtures["future"]!.tenantId, (tx) =>
      tx
        .updateTable("subscriptions")
        .set({ starts_at: new Date(Date.now() + 86_400_000) })
        .where("location_id", "=", fixtures["future"]!.locationId)
        .execute(),
    );
  });
  afterAll(async () => h.close());

  it("Basic resolves exactly the dine-in features; Standard adds online ordering", async () => {
    const basic = await resolve(fixtures["basic"]!);
    expect(basic.planCode).toBe("basic");
    expect([...basic.features].sort()).toEqual([...CATALOGUE_DINE_IN_FEATURES].sort());
    const standard = await resolve(fixtures["standard"]!);
    expect(standard.planCode).toBe("standard");
    expect([...standard.features].sort()).toEqual(
      [...CATALOGUE_DINE_IN_FEATURES, ...CATALOGUE_ONLINE_FEATURES].sort(),
    );
  });

  it("trial and past_due keep access (existing placeholder policy: payment state alone never revokes)", async () => {
    expect((await resolve(fixtures["trial"]!)).features.has("dine_in_pos")).toBe(true);
    expect((await resolve(fixtures["pastDue"]!)).features.has("dine_in_pos")).toBe(true);
  });

  it.each(["suspended", "cancelled", "expired", "ended", "future"])(
    "%s subscription grants nothing (fail closed)",
    async (name) => {
      const ent = await resolve(fixtures[name]!);
      expect(ent.features.size).toBe(0);
    },
  );

  it("a branch without any subscription grants nothing", async () => {
    const f = fixtures["basic"]!;
    const ent = await h.asTenant(f.tenantId, (tx) => resolveEntitlements(tx, randomUUID()));
    expect(ent).toMatchObject({ planCode: null, status: null });
    expect(ent.features.size).toBe(0);
  });

  it("an override for an unregistered feature grants nothing; a revoke removes a plan feature", async () => {
    const f = fixtures["override"]!;
    await asMigrator(f.tenantId, (tx) =>
      tx
        .insertInto("entitlement_overrides")
        .values([
          {
            tenant_id: f.tenantId,
            location_id: f.locationId,
            feature_key: "hot_pepper_integration",
            effect: "grant",
            reason: "test: unregistered key",
            granted_by: "test",
          },
          {
            tenant_id: f.tenantId,
            location_id: f.locationId,
            feature_key: "table_qr_ordering",
            effect: "revoke",
            reason: "test: revoke wins",
            granted_by: "test",
          },
        ])
        .execute(),
    );
    const ent = await resolve(f);
    expect([...ent.features].some((k) => k.includes("hot_pepper"))).toBe(false);
    expect(ent.features.has("table_qr_ordering")).toBe(false);
    expect(ent.features.has("dine_in_pos")).toBe(true);
  });
});
