/**
 * Local development seed: `pnpm --filter @restaurant-platform/api db:seed`.
 * Uses the MIGRATOR credential. Refuses to run unless ALL of these hold (environment-guard.ts):
 *  - APP_ENV is explicitly `development` (there is no default), and NODE_ENV is not `production`;
 *  - the database is on a loopback host without TLS;
 *  - the database holds no accounts other than `*.example.test` fixture accounts (no real restaurant data).
 *
 * Demo staff logins (LOCAL ONLY): <role>@demo.example.test with password DEV_PASSWORD below,
 * where <role> is owner | manager | cashier | waiter | kitchen.
 */
import { Kysely, PostgresDialect, sql } from "kysely";
import pg from "pg";
import { assertLocalDevelopmentDatabase } from "./environment-guard.js";
import { createTenantFixture } from "./fixtures.js";
import type { Database } from "./schema.js";

const DEV_PASSWORD = "local-dev-password-2026";

assertLocalDevelopmentDatabase(process.env, "seed demo data");

const db = new Kysely<Database>({
  dialect: new PostgresDialect({
    pool: new pg.Pool({
      host: process.env["POSTGRES_HOST"],
      port: Number(process.env["POSTGRES_PORT"] ?? 5432),
      database: process.env["POSTGRES_DB"],
      user: process.env["DATABASE_MIGRATOR_USER"],
      password: process.env["DATABASE_MIGRATOR_PASSWORD"],
      max: 1,
    }),
  }),
});

try {
  // Last line of defence: a database with real accounts is never seeded, whatever the environment variables say.
  const real = await db
    .selectFrom("users")
    .select((eb) => eb.fn.countAll<string>().as("n"))
    .where(sql<boolean>`lower(email) NOT LIKE '%.example.test'`)
    .executeTakeFirstOrThrow();
  if (Number(real.n) > 0)
    throw new Error(
      "Refusing to seed demo data: the database contains non-fixture user accounts (real data?)",
    );
  const existing = await db
    .selectFrom("users")
    .select("id")
    .where("email", "=", "owner@demo.example.test")
    .executeTakeFirst();
  if (existing) {
    process.stdout.write("Demo data already present. Reset the database to re-seed.\n");
  } else {
    const f = await createTenantFixture(db, {
      slug: "demo",
      password: DEV_PASSWORD,
      brandHost: "localhost",
      planCode: "standard", // includes online ordering (pickup + delivery)
      online: true,
    });
    process.stdout.write(
      `Seeded demo tenant ${f.tenantId}\n` +
        `  location: ${f.locationId}\n` +
        `  staff logins: ${Object.values(f.users)
          .map((u) => u.email)
          .join(", ")} (password: see seed-dev.ts)\n` +
        `  tables: ${String(f.tables.length)}, menu items: ${String(f.menu.length)}\n` +
        `  guest QR example (${f.tables[2]?.name ?? ""}): http://localhost:3000/t/${f.tables[2]?.qrToken ?? ""}\n` +
        `  online ordering link: http://localhost:3000/order/${f.storeToken ?? ""}\n` +
        `  demo delivery postal codes: 1500002 (free), 1510053 (¥300), 1000005 (outside the area)\n`,
    );
  }
} finally {
  await db.destroy();
}
