/**
 * Migration safety for releases.
 *
 * 1. Order: Kysely refuses to migrate a database when a NEW migration sorts before one that database already ran
 *    ("corrupted migrations"). So every migration that was ever released must stay, in order, at the front of the
 *    list, and anything new must sort after the last released one. `RELEASED` is the list as of the last commit that
 *    reached a shared database; append to it when a release is deployed. (Caught in the Phase 4 review: a stashed,
 *    never-released 2026120601 migration had been registered between released ones.)
 * 2. Upgrade: a database migrated by the previous release, holding printing data in every state, upgrades to the
 *    current code without error and its existing rows satisfy the new constraints (a receipt job never becomes able
 *    to carry a drawer pulse).
 */
import { Kysely, PostgresDialect, sql } from "kysely";
import { Migrator } from "kysely/migration";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTenantFixture } from "../../src/infrastructure/database/fixtures.js";
import {
  StaticMigrationProvider,
  migrateToLatest,
} from "../../src/infrastructure/database/migrator.js";
import { roleNames } from "../../src/infrastructure/database/migrations/roles.js";
import type { Database } from "../../src/infrastructure/database/schema.js";

/** Released to shared databases (origin/main 9ce0ec0). Append on each deployed release; never reorder. */
const RELEASED = [
  "2026112001_foundation",
  "2026112002_dine_in",
  "2026112003_online_ordering",
  "2026112401_menu_item_images",
  "2026112701_storefront",
  "2026112801_floor_pickup",
  "2026112901_kitchen_immediate_preparing",
  "2026113001_menu_scheduling",
  "2026120101_plan_catalogue",
  "2026120201_platform_foundation",
  "2026120301_platform_operations",
  "2026120401_menu_time_prices",
  "2026120401_restaurant_settings",
  "2026120501_business_day_close",
  "2026120801_menu_options",
  "2026120901_plans_staff_call",
  "2026121001_menu_item_takeout_delete",
  "2026121002_printers",
] as const;

const env = (k: string) => {
  const v = process.env[k];
  if (!v) throw new Error(`${k} is required`);
  return v;
};

describe("migration order", () => {
  it("released migrations stay first and in order; new ones sort after the last released one", async () => {
    const names = Object.keys(await new StaticMigrationProvider().getMigrations());
    expect(names.slice(0, RELEASED.length)).toEqual([...RELEASED]);
    const last = RELEASED[RELEASED.length - 1]!;
    for (const n of names.slice(RELEASED.length)) expect(n > last, n).toBe(true);
    expect([...names].sort()).toEqual(names);
  });
});

describe("upgrade from the previous release", () => {
  const database = "restaurant_platform_test_upgrade";
  const conn = {
    host: env("POSTGRES_HOST"),
    port: Number(process.env["POSTGRES_PORT"] ?? 5432),
    database,
    user: env("DATABASE_MIGRATOR_USER"),
    password: env("DATABASE_MIGRATOR_PASSWORD"),
  };
  const su = { user: env("POSTGRES_SUPERUSER"), password: env("POSTGRES_SUPERUSER_PASSWORD") };
  let db: Kysely<Database>;

  async function admin(dbName: string, q: string) {
    const c = new pg.Client({ host: conn.host, port: conn.port, database: dbName, ...su });
    await c.connect();
    try {
      await c.query(q);
    } finally {
      await c.end();
    }
  }

  beforeAll(async () => {
    const { app, relay, platform } = roleNames();
    await admin("postgres", `DROP DATABASE IF EXISTS ${database} WITH (FORCE)`);
    await admin("postgres", `CREATE DATABASE ${database}`);
    await admin(
      database,
      `REVOKE ALL ON DATABASE ${database} FROM PUBLIC;
       GRANT CONNECT ON DATABASE ${database} TO ${conn.user}, ${app}, ${relay}, ${platform};
       REVOKE CREATE ON SCHEMA public FROM PUBLIC;
       CREATE SCHEMA app AUTHORIZATION ${conn.user};
       GRANT USAGE ON SCHEMA app TO ${app}, ${relay}, ${platform};
       ALTER DEFAULT PRIVILEGES FOR ROLE ${conn.user} IN SCHEMA app GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO ${app};
       ALTER DEFAULT PRIVILEGES FOR ROLE ${conn.user} IN SCHEMA app GRANT USAGE, SELECT ON SEQUENCES TO ${app};`,
    );
    db = new Kysely<Database>({
      dialect: new PostgresDialect({ pool: new pg.Pool({ ...conn, max: 1 }) }),
    });
    // The previous release: exactly the released migrations.
    const all = await new StaticMigrationProvider().getMigrations();
    const released = Object.fromEntries(RELEASED.map((n) => [n, all[n]!]));
    const { error } = await new Migrator({
      db,
      provider: { getMigrations: () => Promise.resolve(released) },
      migrationTableSchema: "app",
    }).migrateToLatest();
    if (error) throw error instanceof Error ? error : new Error("migration failed");
  });

  afterAll(async () => {
    await db.destroy();
    await admin("postgres", `DROP DATABASE IF EXISTS ${database} WITH (FORCE)`);
  });

  it("existing printers and print jobs in every state survive the upgrade and fit the new constraints", async () => {
    const f = await createTenantFixture(db, {
      slug: `upgrade-${String(Date.now())}`,
      password: "upgrade-test-password-1",
      planCode: "standard",
    });
    await db.transaction().execute(async (tx) => {
      await sql`SELECT set_config('app.tenant_id', ${f.tenantId}, true)`.execute(tx);
      await sql`INSERT INTO app.printers (tenant_id, location_id, name, model, paper_mm, is_default)
                VALUES (${f.tenantId}, ${f.locationId}, 'Front', 'epson_tm_m30iii', 80, true)`.execute(
        tx,
      );
      for (const status of ["queued", "sent", "printed", "failed"])
        await sql`INSERT INTO app.print_jobs (tenant_id, location_id, printer_id, kind, status, width_dots, height_dots, raster)
                  SELECT ${f.tenantId}, ${f.locationId}, id, 'receipt', ${status}, 8, 1, '\\x00'::bytea
                    FROM app.printers WHERE tenant_id = ${f.tenantId}`.execute(tx);
    });

    expect(await migrateToLatest(conn)).toEqual(["2026121601_pos_hardware"]);
    expect(await migrateToLatest(conn)).toEqual([]);

    await db.transaction().execute(async (tx) => {
      await sql`SELECT set_config('app.tenant_id', ${f.tenantId}, true)`.execute(tx);
      const jobs = await sql<{ status: string; kind: string; drawer_pin: string | null }>`
        SELECT status, kind, drawer_pin FROM app.print_jobs ORDER BY status`.execute(tx);
      expect(jobs.rows).toEqual([
        { status: "failed", kind: "receipt", drawer_pin: null },
        { status: "printed", kind: "receipt", drawer_pin: null },
        { status: "queued", kind: "receipt", drawer_pin: null },
        { status: "sent", kind: "receipt", drawer_pin: null },
      ]);
    });
    // An existing receipt job can never be turned into one that carries a pulse.
    await expect(
      db.transaction().execute(async (tx) => {
        await sql`SELECT set_config('app.tenant_id', ${f.tenantId}, true)`.execute(tx);
        await sql`UPDATE app.print_jobs SET drawer_pin = 'pin2' WHERE kind = 'receipt'`.execute(tx);
      }),
    ).rejects.toThrow(/print_jobs_drawer_shape_check/);
  });
});
