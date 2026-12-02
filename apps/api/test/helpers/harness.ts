/**
 * Integration-test harness: real PostgreSQL (runtime role, RLS enforced), real Redis, real Express app.
 * The migrator connection is used ONLY to create fixtures (as production onboarding tooling would).
 */
import { randomBytes, randomUUID } from "node:crypto";
import { loadConfig } from "@restaurant-platform/config";
import { Kysely, PostgresDialect } from "kysely";
import pg from "pg";
import { createApp } from "../../src/app.js";
import type { AppDeps } from "../../src/app/deps.js";
import {
  type Tx,
  createDb,
  createPool,
  withTenantTransaction,
} from "../../src/infrastructure/database/db.js";
import {
  createTenantFixture,
  type TenantFixture,
} from "../../src/infrastructure/database/fixtures.js";
import type { Database } from "../../src/infrastructure/database/schema.js";
import { createLogger } from "../../src/infrastructure/logging/logger.js";
import { createRedis } from "../../src/infrastructure/redis/redis.js";
import {
  type MemoryStorage,
  createMemoryStorage,
} from "../../src/infrastructure/storage/object-storage.js";
import { type Geocoder, createStaticDemoGeocoder } from "../../src/modules/integrations/index.js";
import { SecretBox } from "../../src/modules/platform-admin/security/secrets.js";
import {
  DEFAULT_RATE_LIMITS,
  type RateLimitConfig,
  createRateLimiters,
} from "../../src/infrastructure/security/rate-limit.js";

export const TEST_PASSWORD = "test-password-not-secret-1";
export const ORIGIN = "http://localhost:3000";
/** Platform administration host/origin used by platform tests (restaurant requests use the default host). */
export const ADMIN_HOST = "admin.test";
export const ADMIN_ORIGIN = "http://admin.test";

const GENEROUS: RateLimitConfig = Object.fromEntries(
  Object.keys(DEFAULT_RATE_LIMITS).map((k) => [k, { points: 10_000, durationSeconds: 60 }]),
) as unknown as RateLimitConfig;

export interface Harness {
  /** Runs a query in a tenant context as the RUNTIME role (RLS applies). */
  asTenant<T>(tenantId: string, fn: (tx: Tx) => Promise<T>): Promise<T>;
  deps: AppDeps;
  /** In-memory object storage (inspect `objects`, inject failures with `failWith`). */
  storage: MemoryStorage;
  app: ReturnType<typeof createApp>;
  migratorDb: Kysely<Database>;
  relayDb: Kysely<Database>;
  fixture(overrides?: Partial<Parameters<typeof createTenantFixture>[1]>): Promise<TenantFixture>;
  close(): Promise<void>;
}

export function migratorDbFor(config: ReturnType<typeof loadConfig>): Kysely<Database> {
  return new Kysely<Database>({
    dialect: new PostgresDialect({
      pool: new pg.Pool({
        host: config.POSTGRES_HOST,
        port: config.POSTGRES_PORT,
        database: config.POSTGRES_DB,
        user: process.env["DATABASE_MIGRATOR_USER"],
        password: process.env["DATABASE_MIGRATOR_PASSWORD"],
        max: 2,
      }),
    }),
  });
}

export function createHarness(
  opts: {
    limits?: Partial<RateLimitConfig>;
    geocoder?: Geocoder;
    /** Server clock for time-based rules (menu schedules, ordering hours). Default: the real clock. */
    clock?: () => Date;
    /** Redis client for the app and rate limiters (outage tests pass an unreachable one). Default: the test Redis. */
    redis?: ReturnType<typeof createRedis>;
    /** Enable the FORRES platform plane (rp_platform pool, admin host, MFA key). */
    platform?: boolean;
  } = {},
): Promise<Harness> {
  const config = loadConfig({
    ...process.env,
    STORAGE_DRIVER: "memory",
    ...(opts.platform
      ? {
          PLATFORM_ADMIN_ENABLED: "true",
          PLATFORM_ADMIN_HOSTS: ADMIN_HOST,
          PLATFORM_ADMIN_ORIGINS: ADMIN_ORIGIN,
          PLATFORM_MFA_KEY: randomBytes(32).toString("base64"),
        }
      : {}),
  });
  const platformDb = opts.platform
    ? createDb(
        createPool(config, {
          user: config.DATABASE_PLATFORM_USER,
          password: config.DATABASE_PLATFORM_PASSWORD ?? "",
          max: 5,
        }),
      )
    : null;
  const storage = createMemoryStorage(config);
  const db = createDb(
    createPool(config, {
      user: config.DATABASE_APP_USER,
      password: config.DATABASE_APP_PASSWORD,
      max: 10,
    }),
  );
  const relayDb = createDb(
    createPool(config, {
      user: config.DATABASE_RELAY_USER,
      password: config.DATABASE_RELAY_PASSWORD ?? "",
      max: 2,
    }),
  );
  const redis = opts.redis ?? createRedis(config, "test");
  const limits = createRateLimiters(
    redis,
    { ...GENEROUS, ...opts.limits },
    `rl-test-${randomUUID()}`,
  );
  const deps: AppDeps = {
    config,
    db,
    redis,
    logger: createLogger(config, "test"),
    limits,
    storage,
    geocoder: opts.geocoder ?? createStaticDemoGeocoder(),
    ...(opts.clock ? { clock: opts.clock } : {}),
    ...(platformDb && config.PLATFORM_MFA_KEY
      ? { platform: { db: platformDb, secrets: new SecretBox(config.PLATFORM_MFA_KEY) } }
      : {}),
  };
  const migratorDb = migratorDbFor(config);
  return Promise.resolve({
    deps,
    storage,
    asTenant: (tenantId, fn) => withTenantTransaction(db, { tenantId }, fn),
    app: createApp(deps),
    migratorDb,
    relayDb,
    fixture: (overrides) =>
      createTenantFixture(migratorDb, {
        slug: randomUUID().slice(0, 8),
        password: TEST_PASSWORD,
        ...overrides,
      }),
    close: async () => {
      await Promise.allSettled([
        db.destroy(),
        relayDb.destroy(),
        migratorDb.destroy(),
        platformDb?.destroy(),
        // An injected, never-connected client cannot QUIT: disconnect it instead.
        opts.redis ? Promise.resolve(redis.disconnect()) : redis.quit(),
      ]);
    },
  });
}
