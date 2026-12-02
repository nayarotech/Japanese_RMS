/**
 * Browser E2E stack only (apps/admin/e2e): recreates an ISOLATED database, migrates it, creates the platform brand
 * through the bootstrap service, then starts the real API server (src/server.ts) on that database.
 *
 * Guard rails: refuses unless APP_ENV=test, the database name ends in "_e2e" and the host is a loopback address, so
 * it can never touch the developer database, the integration-test database or anything remote.
 */
import { Kysely, PostgresDialect } from "kysely";
import pg from "pg";
import { recreateDatabase } from "../../src/infrastructure/database/bootstrap.js";
import type { Database } from "../../src/infrastructure/database/schema.js";
import { createBrand } from "../../src/modules/platform-admin/application/operators.js";

try {
  process.loadEnvFile("../../.env");
} catch {
  /* CI provides the variables */
}
const env = (k: string) => {
  const v = process.env[k];
  if (!v) throw new Error(`${k} is required`);
  return v;
};
const database = env("POSTGRES_DB");
const host = env("POSTGRES_HOST");
if (
  process.env["APP_ENV"] !== "test" ||
  !database.endsWith("_e2e") ||
  !["localhost", "127.0.0.1", "::1"].includes(host)
)
  throw new Error(
    "start-api.ts refuses: requires APP_ENV=test, a *_e2e database and a loopback host",
  );

const port = Number(process.env["POSTGRES_PORT"] ?? 5432);
const migrator = {
  user: env("DATABASE_MIGRATOR_USER"),
  password: env("DATABASE_MIGRATOR_PASSWORD"),
};
await recreateDatabase({
  host,
  port,
  database,
  superuser: { user: env("POSTGRES_SUPERUSER"), password: env("POSTGRES_SUPERUSER_PASSWORD") },
  migrator,
  rolePasswords: {
    app: env("DATABASE_APP_PASSWORD"),
    relay: env("DATABASE_RELAY_PASSWORD"),
    platform: env("DATABASE_PLATFORM_PASSWORD"),
  },
});
const db = new Kysely<Database>({
  dialect: new PostgresDialect({
    pool: new pg.Pool({ host, port, database, ...migrator, max: 1 }),
  }),
});
await createBrand(
  db,
  { displayName: "E2E Brand", shortMark: "E", primaryColor: "#1e3a5f", hosts: ["localhost"] },
  { kind: "cli", label: "cli:e2e-setup", requestId: "e2e-setup" },
);
await db.destroy();
process.stdout.write(`E2E database ${database} ready\n`);
await import("../../src/server.js");
