/**
 * Guards for database tooling that must never touch a real restaurant's data.
 *
 * - `assertLocalDevelopmentDatabase`: the destructive / demo-data scripts (`db:seed`, `db:reset`). Requires an EXPLICIT
 *   `APP_ENV=development` (no default), a non-production build, a loopback database host and no TLS. A deployed
 *   database (managed, TLS, remote host) fails at least one of these checks even if `APP_ENV` was mis-set.
 * - `assertFixtureEnvironment`: development/test fixtures (demo tenants, published demo passwords, every plan).
 * - `assertMigrationEnvironment`: the migration task. Staging/production migrations must use verified TLS.
 *
 * Errors name the variable and the rule, never a credential.
 */

export type Env = Record<string, string | undefined>;

export class EnvironmentGuardError extends Error {
  override name = "EnvironmentGuardError";
}

/** Hosts accepted as "this developer's machine". Container service names are deliberately NOT accepted. */
export const LOCAL_DATABASE_HOSTS: ReadonlySet<string> = new Set(["localhost", "127.0.0.1", "::1"]);

export function assertLocalDevelopmentDatabase(env: Env, action: string): void {
  const appEnv = env["APP_ENV"];
  if (appEnv !== "development")
    throw new EnvironmentGuardError(
      `Refusing to ${action}: APP_ENV must be explicitly set to development (got ${appEnv ?? "unset"})`,
    );
  if (env["NODE_ENV"] === "production")
    throw new EnvironmentGuardError(`Refusing to ${action}: NODE_ENV=production`);
  const host = env["POSTGRES_HOST"];
  if (!host || !LOCAL_DATABASE_HOSTS.has(host))
    throw new EnvironmentGuardError(
      `Refusing to ${action}: POSTGRES_HOST must be a local loopback host (${[...LOCAL_DATABASE_HOSTS].join(", ")})`,
    );
  const sslMode = env["DATABASE_SSL_MODE"] ?? "disable";
  if (sslMode !== "disable")
    throw new EnvironmentGuardError(
      `Refusing to ${action}: DATABASE_SSL_MODE=${sslMode} indicates a deployed database`,
    );
}

/** Fixtures create demo tenants with a published password and assign plans directly: development and tests only. */
export function assertFixtureEnvironment(env: Env): void {
  const appEnv = env["APP_ENV"];
  if (appEnv !== "development" && appEnv !== "test")
    throw new EnvironmentGuardError(
      `Refusing to create development fixtures: APP_ENV must be development or test (got ${appEnv ?? "unset"})`,
    );
  if (env["NODE_ENV"] === "production")
    throw new EnvironmentGuardError("Refusing to create development fixtures: NODE_ENV=production");
}

const APP_ENVS = new Set(["development", "test", "staging", "production"]);

/** Returns whether the migrator connection should use TLS. Throws on unsafe or ambiguous settings. */
export function assertMigrationEnvironment(env: Env): { ssl: boolean } {
  const appEnv = env["APP_ENV"];
  if (!appEnv || !APP_ENVS.has(appEnv))
    throw new EnvironmentGuardError(
      `Refusing to migrate: APP_ENV must be explicitly set (${[...APP_ENVS].join(", ")})`,
    );
  const sslMode = env["DATABASE_SSL_MODE"] ?? "disable";
  if ((appEnv === "staging" || appEnv === "production") && sslMode !== "verify-full")
    throw new EnvironmentGuardError(
      `Refusing to migrate: APP_ENV=${appEnv} requires DATABASE_SSL_MODE=verify-full`,
    );
  if (env["NODE_ENV"] === "production" && appEnv !== "staging" && appEnv !== "production")
    throw new EnvironmentGuardError(
      `Refusing to migrate: NODE_ENV=production requires APP_ENV=staging or production`,
    );
  return { ssl: sslMode !== "disable" };
}
