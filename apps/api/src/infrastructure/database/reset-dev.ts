/**
 * `pnpm --filter @restaurant-platform/api db:reset`: drop + recreate + migrate the LOCAL database.
 * Destructive: refuses unless APP_ENV is explicitly development and the database is local (environment-guard.ts).
 */
import { recreateDatabase } from "./bootstrap.js";
import { assertLocalDevelopmentDatabase } from "./environment-guard.js";

assertLocalDevelopmentDatabase(process.env, "reset the database");
const e = (k: string) => {
  const v = process.env[k];
  if (!v) throw new Error(`${k} is required`);
  return v;
};
await recreateDatabase({
  host: e("POSTGRES_HOST"),
  port: Number(process.env["POSTGRES_PORT"] ?? 5432),
  database: e("POSTGRES_DB"),
  superuser: { user: e("POSTGRES_SUPERUSER"), password: e("POSTGRES_SUPERUSER_PASSWORD") },
  migrator: { user: e("DATABASE_MIGRATOR_USER"), password: e("DATABASE_MIGRATOR_PASSWORD") },
  rolePasswords: {
    app: e("DATABASE_APP_PASSWORD"),
    relay: e("DATABASE_RELAY_PASSWORD"),
    // Only needed when the platform role does not exist yet (bootstrap explains if it is missing).
    platform: process.env["DATABASE_PLATFORM_PASSWORD"] ?? "",
  },
});
process.stdout.write("Local database recreated and migrated. Run db:seed for demo data.\n");
