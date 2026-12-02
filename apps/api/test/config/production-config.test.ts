/**
 * Production configuration guards (audit B-10 / S-H4, checklist X-8). Every unsafe combination must FAIL CLOSED at
 * startup, and the error must name the variable without echoing a secret.
 */
import { describe, expect, it } from "vitest";
import { ConfigError, loadConfig } from "@restaurant-platform/config";
import {
  EnvironmentGuardError,
  assertFixtureEnvironment,
  assertLocalDevelopmentDatabase,
  assertMigrationEnvironment,
} from "../../src/infrastructure/database/environment-guard.js";

const SESSION_SECRET = "prod-like-session-secret-0123456789-abcdefghijklmnop";
const DB_PASSWORD = "prod-like-db-password-7f3a9c";
const REDIS_PASSWORD = "prod-like-redis-password-b81e";

/** A complete, SAFE production environment. Each test breaks exactly one thing. */
const SAFE_PRODUCTION: Record<string, string> = {
  NODE_ENV: "production",
  APP_ENV: "production",
  APP_PUBLIC_ORIGINS: "https://app.insyokuten.jp",
  POSTGRES_HOST: "db.internal.example",
  POSTGRES_DB: "restaurant_platform",
  DATABASE_APP_USER: "rp_app",
  DATABASE_APP_PASSWORD: DB_PASSWORD,
  DATABASE_SSL_MODE: "verify-full",
  REDIS_URL: "rediss://cache.internal.example:6379",
  REDIS_PASSWORD,
  REDIS_TLS: "true",
  SESSION_SECRET,
  COOKIE_SECURE: "true",
  LOG_PRETTY: "false",
  GEOCODER_PROVIDER: "disabled",
  STORAGE_DRIVER: "s3",
  STORAGE_BUCKET: "rp-menu-images",
};

const LOCAL_DEV: Record<string, string> = {
  APP_ENV: "development",
  POSTGRES_HOST: "localhost",
  POSTGRES_DB: "restaurant_platform",
  DATABASE_APP_USER: "rp_app",
  DATABASE_APP_PASSWORD: "local-dev-only-change-me",
  REDIS_URL: "redis://localhost:6379",
  SESSION_SECRET: "replace-with-generated-local-secret-of-at-least-32-chars",
  COOKIE_SECURE: "false",
  LOG_PRETTY: "true",
  GEOCODER_PROVIDER: "static_demo",
  STORAGE_DRIVER: "local",
};

function without(env: Record<string, string>, key: string): Record<string, string> {
  return Object.fromEntries(Object.entries(env).filter(([k]) => k !== key));
}

function configError(env: Record<string, string | undefined>): string {
  try {
    loadConfig(env);
  } catch (err) {
    expect(err).toBeInstanceOf(ConfigError);
    return (err as Error).message;
  }
  throw new Error("expected loadConfig to throw");
}

describe("APP_ENV is explicit", () => {
  it("a safe production configuration starts", () => {
    const cfg = loadConfig(SAFE_PRODUCTION);
    expect(cfg.APP_ENV).toBe("production");
    expect(Object.isFrozen(cfg)).toBe(true);
  });

  it("local development configuration still starts (development functionality preserved)", () => {
    expect(loadConfig(LOCAL_DEV).APP_ENV).toBe("development");
  });

  it("missing APP_ENV fails, even for a development build (no silent default)", () => {
    expect(configError(without(LOCAL_DEV, "APP_ENV"))).toMatch(/APP_ENV: is required/);
  });

  it("missing APP_ENV in a production build fails", () => {
    expect(configError(without(SAFE_PRODUCTION, "APP_ENV"))).toMatch(/APP_ENV: is required/);
  });

  it("an unknown APP_ENV value fails", () => {
    expect(configError({ ...SAFE_PRODUCTION, APP_ENV: "prod" })).toMatch(/APP_ENV: must be one of/);
  });

  it.each(["development", "test"])(
    "NODE_ENV=production with APP_ENV=%s fails (production image with development settings)",
    (appEnv) => {
      expect(configError({ ...LOCAL_DEV, NODE_ENV: "production", APP_ENV: appEnv })).toMatch(
        /NODE_ENV=production requires APP_ENV=staging or APP_ENV=production/,
      );
    },
  );

  it("staging gets the same guards as production", () => {
    expect(configError({ ...SAFE_PRODUCTION, APP_ENV: "staging", COOKIE_SECURE: "false" })).toMatch(
      /Unsafe staging configuration: COOKIE_SECURE must be true/,
    );
  });
});

describe("deployed-environment guards fail closed", () => {
  const cases: [string, Record<string, string>, RegExp][] = [
    ["insecure cookies", { COOKIE_SECURE: "false" }, /COOKIE_SECURE must be true/],
    [
      "database without TLS",
      { DATABASE_SSL_MODE: "disable" },
      /DATABASE_SSL_MODE must be verify-full/,
    ],
    [
      "database TLS without certificate verification",
      { DATABASE_SSL_MODE: "require" },
      /DATABASE_SSL_MODE must be verify-full/,
    ],
    ["Redis without TLS", { REDIS_TLS: "false" }, /REDIS_TLS must be true/],
    ["pretty (non-JSON) logs", { LOG_PRETTY: "true" }, /LOG_PRETTY must be false/],
    ["demo geocoder", { GEOCODER_PROVIDER: "static_demo" }, /static_demo is for development/],
    ["local image storage", { STORAGE_DRIVER: "local" }, /STORAGE_DRIVER must be s3/],
    ["in-memory image storage", { STORAGE_DRIVER: "memory" }, /STORAGE_DRIVER must be s3/],
    [
      "plain-http public image URL",
      { STORAGE_PUBLIC_BASE_URL: "http://cdn.example.jp" },
      /STORAGE_PUBLIC_BASE_URL must use https/,
    ],
    [
      "plain-http S3 endpoint",
      { STORAGE_ENDPOINT: "http://s3.example.jp" },
      /STORAGE_ENDPOINT must use https/,
    ],
    [
      "plain-http public origin",
      { APP_PUBLIC_ORIGINS: "http://app.insyokuten.jp" },
      /APP_PUBLIC_ORIGINS entry 1 must use https/,
    ],
    [
      "localhost public origin",
      { APP_PUBLIC_ORIGINS: "https://app.insyokuten.jp,https://localhost:3000" },
      /APP_PUBLIC_ORIGINS entry 2 must not be a local host/,
    ],
    [
      "loopback IP public origin",
      { APP_PUBLIC_ORIGINS: "https://127.0.0.1" },
      /APP_PUBLIC_ORIGINS entry 1 must not be a local host/,
    ],
    [
      "public origin with a path",
      { APP_PUBLIC_ORIGINS: "https://app.insyokuten.jp/pos" },
      /APP_PUBLIC_ORIGINS entry 1 must be an origin only/,
    ],
    [
      "template session secret",
      { SESSION_SECRET: "replace-with-generated-local-secret-of-at-least-32-chars" },
      /SESSION_SECRET is a placeholder value/,
    ],
    [
      "template database password",
      { DATABASE_APP_PASSWORD: "local-dev-only-change-me" },
      /DATABASE_APP_PASSWORD is a placeholder value/,
    ],
    [
      "template relay password",
      { DATABASE_RELAY_PASSWORD: "local-dev-only-change-me" },
      /DATABASE_RELAY_PASSWORD is a placeholder value/,
    ],
    [
      "template Redis password",
      { REDIS_PASSWORD: "local-dev-only-change-me" },
      /REDIS_PASSWORD is a placeholder value/,
    ],
  ];

  it.each(cases)("%s is refused", (_name, change, expected) => {
    expect(configError({ ...SAFE_PRODUCTION, ...change })).toMatch(expected);
  });

  it("Redis without authentication is refused", () => {
    expect(configError(without(SAFE_PRODUCTION, "REDIS_PASSWORD"))).toMatch(
      /Redis authentication is required/,
    );
  });

  it("Redis authentication may come from the URL instead", () => {
    const env = {
      ...without(SAFE_PRODUCTION, "REDIS_PASSWORD"),
      REDIS_URL: `rediss://default:${REDIS_PASSWORD}@cache.internal.example:6379`,
    };
    expect(loadConfig(env).REDIS_URL).toContain("cache.internal.example");
  });

  it("S3 storage without a bucket is refused", () => {
    expect(configError(without(SAFE_PRODUCTION, "STORAGE_BUCKET"))).toMatch(
      /STORAGE_DRIVER=s3 requires STORAGE_BUCKET/,
    );
  });

  it("missing required variables are refused", () => {
    for (const key of ["POSTGRES_HOST", "DATABASE_APP_PASSWORD", "REDIS_URL", "SESSION_SECRET"]) {
      expect(configError(without(SAFE_PRODUCTION, key))).toContain(key);
    }
  });

  it("a short session secret is refused", () => {
    expect(configError({ ...SAFE_PRODUCTION, SESSION_SECRET: "too-short" })).toMatch(
      /SESSION_SECRET/,
    );
  });

  it("reports every problem at once", () => {
    const message = configError({
      ...SAFE_PRODUCTION,
      COOKIE_SECURE: "false",
      REDIS_TLS: "false",
      STORAGE_DRIVER: "local",
    });
    expect(message).toMatch(/COOKIE_SECURE/);
    expect(message).toMatch(/REDIS_TLS/);
    expect(message).toMatch(/STORAGE_DRIVER/);
  });

  it("errors never contain secret values", () => {
    const secrets = [SESSION_SECRET, DB_PASSWORD, REDIS_PASSWORD, "local-dev-only-change-me"];
    const messages = [
      configError({ ...SAFE_PRODUCTION, COOKIE_SECURE: "false" }),
      configError({ ...SAFE_PRODUCTION, DATABASE_APP_PASSWORD: "local-dev-only-change-me" }),
      configError({ ...SAFE_PRODUCTION, SESSION_SECRET: "short" }),
      configError({
        ...without(SAFE_PRODUCTION, "REDIS_PASSWORD"),
        REDIS_URL: `rediss://default:${REDIS_PASSWORD}@cache.internal.example`,
        REDIS_TLS: "false",
      }),
      configError({ ...SAFE_PRODUCTION, NODE_ENV: "production", APP_ENV: "development" }),
    ];
    for (const message of messages)
      for (const secret of secrets) expect(message).not.toContain(secret);
  });
});

describe("database tooling guards (seed, reset, fixtures, migrations)", () => {
  const LOCAL_DB = {
    APP_ENV: "development",
    POSTGRES_HOST: "localhost",
    DATABASE_SSL_MODE: "disable",
  };
  const guardError = (fn: () => unknown): string => {
    try {
      fn();
    } catch (err) {
      expect(err).toBeInstanceOf(EnvironmentGuardError);
      return (err as Error).message;
    }
    throw new Error("expected the guard to throw");
  };

  it("seed/reset run against a local development database", () => {
    expect(() => {
      assertLocalDevelopmentDatabase(LOCAL_DB, "seed demo data");
    }).not.toThrow();
    expect(() => {
      assertLocalDevelopmentDatabase({ ...LOCAL_DB, POSTGRES_HOST: "127.0.0.1" }, "seed");
    }).not.toThrow();
  });

  it.each([
    ["APP_ENV unset (no default)", { APP_ENV: undefined }, /APP_ENV must be explicitly set/],
    ["APP_ENV=production", { APP_ENV: "production" }, /APP_ENV must be explicitly set/],
    ["APP_ENV=staging", { APP_ENV: "staging" }, /APP_ENV must be explicitly set/],
    ["APP_ENV=test", { APP_ENV: "test" }, /APP_ENV must be explicitly set/],
    ["NODE_ENV=production", { NODE_ENV: "production" }, /NODE_ENV=production/],
    ["remote database host", { POSTGRES_HOST: "db.internal.example" }, /POSTGRES_HOST/],
    ["container service host", { POSTGRES_HOST: "postgres" }, /POSTGRES_HOST/],
    ["database TLS (deployed DB)", { DATABASE_SSL_MODE: "verify-full" }, /DATABASE_SSL_MODE/],
  ])("seed/reset refuse: %s", (_name, change, expected) => {
    expect(
      guardError(() => {
        assertLocalDevelopmentDatabase({ ...LOCAL_DB, ...change }, "seed demo data");
      }),
    ).toMatch(expected);
  });

  it("fixtures (demo accounts, direct plan assignment) refuse outside development/test", () => {
    expect(() => {
      assertFixtureEnvironment({ APP_ENV: "test" });
    }).not.toThrow();
    expect(() => {
      assertFixtureEnvironment({ APP_ENV: "development" });
    }).not.toThrow();
    for (const env of [
      {},
      { APP_ENV: "production" },
      { APP_ENV: "staging" },
      { APP_ENV: "development", NODE_ENV: "production" },
    ])
      expect(
        guardError(() => {
          assertFixtureEnvironment(env);
        }),
      ).toMatch(/Refusing to create development fixtures/);
  });

  it("migrations require an explicit APP_ENV and verified TLS when deployed", () => {
    expect(assertMigrationEnvironment({ APP_ENV: "development" })).toEqual({ ssl: false });
    expect(
      assertMigrationEnvironment({
        APP_ENV: "production",
        NODE_ENV: "production",
        DATABASE_SSL_MODE: "verify-full",
      }),
    ).toEqual({ ssl: true });
    expect(guardError(() => assertMigrationEnvironment({}))).toMatch(/APP_ENV must be explicitly/);
    expect(guardError(() => assertMigrationEnvironment({ APP_ENV: "production" }))).toMatch(
      /requires DATABASE_SSL_MODE=verify-full/,
    );
    expect(
      guardError(() =>
        assertMigrationEnvironment({ APP_ENV: "staging", DATABASE_SSL_MODE: "require" }),
      ),
    ).toMatch(/requires DATABASE_SSL_MODE=verify-full/);
    expect(
      guardError(() =>
        assertMigrationEnvironment({ APP_ENV: "development", NODE_ENV: "production" }),
      ),
    ).toMatch(/NODE_ENV=production requires/);
  });
});

describe("platform administration configuration (Phase 2A)", () => {
  const MFA_KEY = Buffer.alloc(32, 7).toString("base64");
  const SAFE_PLATFORM: Record<string, string> = {
    ...SAFE_PRODUCTION,
    PLATFORM_ADMIN_ENABLED: "true",
    PLATFORM_ADMIN_HOSTS: "admin.insyokuten.jp",
    PLATFORM_ADMIN_ORIGINS: "https://admin.insyokuten.jp",
    PLATFORM_MFA_KEY: MFA_KEY,
    DATABASE_PLATFORM_PASSWORD: "prod-like-platform-password-91c",
  };

  it("is off by default and a safe deployed platform configuration starts", () => {
    expect(loadConfig(SAFE_PRODUCTION).PLATFORM_ADMIN_ENABLED).toBe(false);
    const cfg = loadConfig(SAFE_PLATFORM);
    expect(cfg.PLATFORM_ADMIN_ENABLED).toBe(true);
    expect(cfg.PLATFORM_SESSION_IDLE_MINUTES).toBe(15);
    expect(cfg.PLATFORM_SESSION_ABSOLUTE_HOURS).toBe(8);
    expect(cfg.INVITATION_TTL_HOURS).toBe(72);
    expect(cfg.PASSWORD_RESET_TTL_MINUTES).toBe(30);
  });

  it.each([
    ["no MFA key", { PLATFORM_MFA_KEY: undefined }, /PLATFORM_MFA_KEY must be 32 random bytes/],
    [
      "a short MFA key",
      { PLATFORM_MFA_KEY: Buffer.alloc(16).toString("base64") },
      /PLATFORM_MFA_KEY/,
    ],
    [
      "no platform DB password",
      { DATABASE_PLATFORM_PASSWORD: undefined },
      /DATABASE_PLATFORM_PASSWORD/,
    ],
    ["no admin host", { PLATFORM_ADMIN_HOSTS: "" }, /PLATFORM_ADMIN_HOSTS is required/],
    ["no admin origin", { PLATFORM_ADMIN_ORIGINS: "" }, /PLATFORM_ADMIN_ORIGINS is required/],
    [
      "an http admin origin",
      { PLATFORM_ADMIN_ORIGINS: "http://admin.insyokuten.jp" },
      /PLATFORM_ADMIN_ORIGINS entry 1 must use https/,
    ],
    [
      "the admin host shared with the restaurant app",
      { PLATFORM_ADMIN_HOSTS: "app.insyokuten.jp" },
      /must not include a restaurant app host/,
    ],
    ["a local admin host", { PLATFORM_ADMIN_HOSTS: "localhost" }, /must not include a local host/],
    [
      "a template platform DB password",
      { DATABASE_PLATFORM_PASSWORD: "local-dev-only-change-me" },
      /DATABASE_PLATFORM_PASSWORD is a placeholder/,
    ],
    [
      "an http restaurant link base",
      { RESTAURANT_APP_URL: "http://app.insyokuten.jp" },
      /RESTAURANT_APP_URL must be an https origin/,
    ],
  ])("refuses %s", (_name, change, expected) => {
    const env: Record<string, string | undefined> = { ...SAFE_PLATFORM, ...change };
    expect(configError(env)).toMatch(expected);
  });

  it("platform errors never echo the MFA key or the platform password", () => {
    const message = configError({
      ...SAFE_PLATFORM,
      COOKIE_SECURE: "false",
      PLATFORM_ADMIN_HOSTS: "localhost",
    });
    expect(message).not.toContain(MFA_KEY);
    expect(message).not.toContain("prod-like-platform-password-91c");
  });
});
