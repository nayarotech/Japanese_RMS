/**
 * @restaurant-platform/config: typed, validated runtime configuration.
 *
 * Parse once at process start (`loadConfig(process.env)`), fail fast on invalid values, then pass the
 * frozen object explicitly. Business code never reads `process.env` directly.
 */
import { z } from "zod";

const bool = z.enum(["true", "false"]).transform((v) => v === "true");

const csv = z.string().transform((v) =>
  v
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean),
);

export const APP_ENVS = ["development", "test", "staging", "production"] as const;
export type AppEnv = (typeof APP_ENVS)[number];

const EnvSchema = z.object({
  // REQUIRED, no default: every staging/production guard below depends on it, so a deployment that forgets it must
  // fail to start rather than silently run with development settings.
  APP_ENV: z.enum(APP_ENVS, {
    error: (issue) =>
      issue.input === undefined
        ? `is required (one of ${APP_ENVS.join(", ")})`
        : `must be one of ${APP_ENVS.join(", ")}`,
  }),
  INSTANCE_NAME: z.string().default("local"),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
  LOG_PRETTY: bool.default(false),

  API_PORT: z.coerce.number().int().min(0).max(65535).default(4000),
  WORKER_HEALTH_PORT: z.coerce.number().int().min(0).max(65535).default(4100),
  APP_PUBLIC_ORIGINS: csv.default(["http://localhost:3000"]),
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(5).default(1),

  POSTGRES_HOST: z.string().min(1),
  POSTGRES_PORT: z.coerce.number().int().default(5432),
  POSTGRES_DB: z.string().min(1),
  DATABASE_APP_USER: z.string().min(1),
  DATABASE_APP_PASSWORD: z.string().min(1),
  DATABASE_RELAY_USER: z.string().min(1).default("rp_relay"),
  DATABASE_RELAY_PASSWORD: z.string().min(1).optional(),
  DATABASE_POOL_MAX: z.coerce.number().int().min(1).max(100).default(10),
  DATABASE_STATEMENT_TIMEOUT_MS: z.coerce.number().int().min(100).default(5000),
  DATABASE_SSL_MODE: z.enum(["disable", "require", "verify-full"]).default("disable"),

  REDIS_URL: z.string().min(1),
  REDIS_PASSWORD: z.string().optional(),
  REDIS_TLS: bool.default(false),

  // Secret for HMAC-derived values (CSRF tokens). At least 32 characters; rotate to invalidate CSRF tokens.
  SESSION_SECRET: z.string().min(32),
  SESSION_IDLE_TIMEOUT_MINUTES: z.coerce
    .number()
    .int()
    .min(5)
    .max(24 * 60)
    .default(30),
  SESSION_ABSOLUTE_TIMEOUT_HOURS: z.coerce.number().int().min(1).max(72).default(12),
  COOKIE_SECURE: bool.default(true),

  SOCKET_IO_PATH: z.string().default("/socket.io"),
  SHUTDOWN_GRACE_PERIOD_MS: z.coerce.number().int().min(0).default(25000),

  DEFAULT_LOCALE: z.enum(["ja", "en"]).default("ja"),

  // Address geocoding for delivery-area checks. No paid provider is selected yet (docs/architecture/15-online-ordering.md):
  // "disabled" = delivery orders are refused (fail closed); "static_demo" = built-in demo postal codes (dev/test only).
  GEOCODER_PROVIDER: z.enum(["disabled", "static_demo"]).default("disabled"),
  GEOCODER_TIMEOUT_MS: z.coerce.number().int().min(200).max(10_000).default(3000),
  DEFAULT_TIME_ZONE: z.string().default("Asia/Tokyo"),

  // Object storage for menu item photos (docs/architecture/16-menu-item-images.md). Binaries never go to PostgreSQL.
  // "s3" = any S3-compatible service (required in staging/production); "local" = a directory on this machine
  // (single-host development only); "memory" = in-process (tests only).
  STORAGE_DRIVER: z.enum(["s3", "local", "memory"]).default("local"),
  STORAGE_LOCAL_DIR: z.string().min(1).default(".data/storage"),
  STORAGE_ENDPOINT: z.string().optional(),
  STORAGE_REGION: z.string().min(1).default("ap-northeast-1"),
  STORAGE_BUCKET: z.string().optional(),
  STORAGE_ACCESS_KEY_ID: z.string().optional(),
  STORAGE_SECRET_ACCESS_KEY: z.string().optional(),
  STORAGE_FORCE_PATH_STYLE: bool.default(false),
  // Public delivery base URL (CDN or public-read bucket) for stored objects, without a trailing slash.
  // Empty = images are served by the API at /api/v1/public/media/* (works behind the same-origin load balancer).
  STORAGE_PUBLIC_BASE_URL: z
    .string()
    .optional()
    .transform((v) => (v ? v.replace(/\/+$/, "") : undefined)),
  // Restaurant web app base URL used in activation / password-reset links. Default: the first APP_PUBLIC_ORIGINS entry.
  RESTAURANT_APP_URL: z
    .string()
    .optional()
    .transform((v) => (v ? v.replace(/\/+$/, "") : undefined)),
  INVITATION_TTL_HOURS: z.coerce.number().int().min(1).max(168).default(72),
  PASSWORD_RESET_TTL_MINUTES: z.coerce.number().int().min(5).max(120).default(30),

  // FORRES platform administration (docs/production-readiness/04-platform-admin-spec.md). Off unless enabled.
  PLATFORM_ADMIN_ENABLED: bool.default(false),
  // Hosts that serve /api/v1/platform (e.g. admin.insyokuten.jp). Requests for any other Host get 404.
  PLATFORM_ADMIN_HOSTS: csv.default([]),
  // Browser origins allowed to call platform mutations (Origin check, like APP_PUBLIC_ORIGINS for staff).
  PLATFORM_ADMIN_ORIGINS: csv.default([]),
  // AES-256-GCM key (base64, 32 bytes) for operator TOTP secrets at rest. From the secret manager in deployments.
  PLATFORM_MFA_KEY: z.string().optional(),
  DATABASE_PLATFORM_USER: z.string().min(1).default("rp_platform"),
  DATABASE_PLATFORM_PASSWORD: z.string().min(1).optional(),
  // Label shown in authenticator apps next to the operator's email (white-label: no developer names).
  PLATFORM_TOTP_ISSUER: z.string().trim().min(1).max(40).default("Platform Admin"),
  PLATFORM_SESSION_IDLE_MINUTES: z.coerce.number().int().min(5).max(60).default(15),
  PLATFORM_SESSION_ABSOLUTE_HOURS: z.coerce.number().int().min(1).max(12).default(8),

  MENU_IMAGE_MAX_BYTES: z.coerce
    .number()
    .int()
    .min(100_000)
    .max(20 * 1024 * 1024)
    .default(5 * 1024 * 1024),
});

export type AppConfig = Readonly<z.infer<typeof EnvSchema>>;

export class ConfigError extends Error {
  override name = "ConfigError";
}

/** Deployed environments: every production guard applies. */
export function isDeployedEnv(appEnv: AppEnv): boolean {
  return appEnv === "staging" || appEnv === "production";
}

/**
 * Placeholder secrets shipped in `.env.example` / docs. A deployed environment that still carries one was configured
 * by copying the template. Matched exactly (plus the "change-me" marker), never by printing the value.
 */
const PLACEHOLDER_SECRETS = new Set([
  "local-dev-only-change-me",
  "replace-with-generated-local-secret-of-at-least-32-chars",
]);
function isPlaceholderSecret(value: string | undefined): boolean {
  return value !== undefined && (PLACEHOLDER_SECRETS.has(value) || /change-?me/i.test(value));
}

const LOCAL_HOSTNAMES = new Set(["localhost", "127.0.0.1", "[::1]", "0.0.0.0"]);
// Browser Origin header shape: scheme://host[:port], lower-case host, no path/query/credentials.
const ORIGIN_RE = /^(https?):\/\/([a-z0-9.-]+|\[[0-9a-f:.]+\])(?::(\d{1,5}))?$/;

/** Problems with a public origin in a deployed environment (https, not a loopback host, origin only). */
function originProblem(origin: string): string | null {
  const m = ORIGIN_RE.exec(origin);
  if (!m) return "must be an origin only (https://host[:port], lower case, no path)";
  const [, scheme = "", host = ""] = m;
  if (scheme !== "https") return "must use https";
  if (LOCAL_HOSTNAMES.has(host) || host.endsWith(".localhost") || host.startsWith("127."))
    return "must not be a local host";
  return null;
}

/** The Redis URL carries a password (redis[s]://[user]:password@host). Checked, never logged. */
function redisUrlHasPassword(redisUrl: string): boolean {
  return /^rediss?:\/\/[^@/]*:[^@/]+@/.test(redisUrl);
}

/**
 * Staging/production guards. Returns human-readable problems that name the VARIABLE, never its value, so the
 * startup error can be logged safely. Exported for tests.
 */
export function deployedEnvProblems(cfg: AppConfig): string[] {
  const problems: string[] = [];
  if (!cfg.COOKIE_SECURE) problems.push("COOKIE_SECURE must be true");
  if (cfg.DATABASE_SSL_MODE !== "verify-full")
    problems.push("DATABASE_SSL_MODE must be verify-full");
  if (cfg.LOG_PRETTY) problems.push("LOG_PRETTY must be false");
  if (!cfg.REDIS_TLS) problems.push("REDIS_TLS must be true");
  if (!cfg.REDIS_PASSWORD && !redisUrlHasPassword(cfg.REDIS_URL))
    problems.push("Redis authentication is required (REDIS_PASSWORD or a password in REDIS_URL)");
  if (cfg.GEOCODER_PROVIDER === "static_demo")
    problems.push("GEOCODER_PROVIDER=static_demo is for development and tests only");
  if (cfg.STORAGE_DRIVER !== "s3")
    problems.push("STORAGE_DRIVER must be s3 (local/memory storage is not shared across replicas)");
  if (cfg.STORAGE_PUBLIC_BASE_URL && !cfg.STORAGE_PUBLIC_BASE_URL.startsWith("https://"))
    problems.push("STORAGE_PUBLIC_BASE_URL must use https");
  if (cfg.STORAGE_ENDPOINT && !cfg.STORAGE_ENDPOINT.startsWith("https://"))
    problems.push("STORAGE_ENDPOINT must use https");
  if (cfg.APP_PUBLIC_ORIGINS.length === 0)
    problems.push("APP_PUBLIC_ORIGINS must list the public origin(s)");
  for (const [i, origin] of cfg.APP_PUBLIC_ORIGINS.entries()) {
    const problem = originProblem(origin);
    if (problem) problems.push(`APP_PUBLIC_ORIGINS entry ${String(i + 1)} ${problem}`);
  }
  if (cfg.RESTAURANT_APP_URL && originProblem(cfg.RESTAURANT_APP_URL))
    problems.push("RESTAURANT_APP_URL must be an https origin");
  if (cfg.PLATFORM_ADMIN_ENABLED) {
    for (const [i, origin] of cfg.PLATFORM_ADMIN_ORIGINS.entries()) {
      const problem = originProblem(origin);
      if (problem) problems.push(`PLATFORM_ADMIN_ORIGINS entry ${String(i + 1)} ${problem}`);
    }
    // The admin host must not be a restaurant app host: the operator cookie stays on its own host.
    const appHosts = new Set(cfg.APP_PUBLIC_ORIGINS.map((o) => o.replace(/^https?:\/\//, "")));
    if (cfg.PLATFORM_ADMIN_HOSTS.some((host) => appHosts.has(host)))
      problems.push("PLATFORM_ADMIN_HOSTS must not include a restaurant app host");
    if (cfg.PLATFORM_ADMIN_HOSTS.some((host) => LOCAL_HOSTNAMES.has(host)))
      problems.push("PLATFORM_ADMIN_HOSTS must not include a local host");
  }
  for (const name of [
    "SESSION_SECRET",
    "DATABASE_APP_PASSWORD",
    "DATABASE_RELAY_PASSWORD",
    "DATABASE_PLATFORM_PASSWORD",
    "PLATFORM_MFA_KEY",
    "REDIS_PASSWORD",
  ] as const) {
    if (isPlaceholderSecret(cfg[name]))
      problems.push(`${name} is a placeholder value from the template; generate a real secret`);
  }
  return problems;
}

export function loadConfig(env: Record<string, string | undefined>): AppConfig {
  const parsed = EnvSchema.safeParse(env);
  if (!parsed.success) {
    // Zod messages describe the rule (type, length, allowed options), not the received value.
    const issues = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    throw new ConfigError(`Invalid configuration: ${issues}`);
  }
  const cfg = parsed.data;

  // A production build (the Docker images set NODE_ENV=production) must declare a deployed environment. This stops
  // an image from starting with APP_ENV=development/test, which would switch every guard below off.
  const nodeEnv = env["NODE_ENV"];
  if (nodeEnv === "production" && !isDeployedEnv(cfg.APP_ENV))
    throw new ConfigError(
      `Inconsistent configuration: NODE_ENV=production requires APP_ENV=staging or APP_ENV=production (got APP_ENV=${cfg.APP_ENV})`,
    );

  // Production guards: refuse to start with unsafe settings.
  if (isDeployedEnv(cfg.APP_ENV)) {
    const problems = deployedEnvProblems(cfg);
    if (problems.length > 0)
      throw new ConfigError(`Unsafe ${cfg.APP_ENV} configuration: ${problems.join("; ")}`);
  }
  if (cfg.PLATFORM_ADMIN_ENABLED) {
    const missing: string[] = [];
    if (!cfg.PLATFORM_MFA_KEY || !/^[A-Za-z0-9+/]{43}=$/.test(cfg.PLATFORM_MFA_KEY))
      missing.push("PLATFORM_MFA_KEY must be 32 random bytes, base64-encoded");
    if (!cfg.DATABASE_PLATFORM_PASSWORD) missing.push("DATABASE_PLATFORM_PASSWORD is required");
    if (cfg.PLATFORM_ADMIN_HOSTS.length === 0) missing.push("PLATFORM_ADMIN_HOSTS is required");
    if (cfg.PLATFORM_ADMIN_ORIGINS.length === 0) missing.push("PLATFORM_ADMIN_ORIGINS is required");
    if (missing.length > 0)
      throw new ConfigError(`PLATFORM_ADMIN_ENABLED=true: ${missing.join("; ")}`);
  }
  if (cfg.STORAGE_DRIVER === "s3" && !cfg.STORAGE_BUCKET)
    throw new ConfigError("STORAGE_DRIVER=s3 requires STORAGE_BUCKET");
  // Static keys are optional (the SDK's default chain, e.g. a task role, is preferred) but must come as a pair.
  if (Boolean(cfg.STORAGE_ACCESS_KEY_ID) !== Boolean(cfg.STORAGE_SECRET_ACCESS_KEY))
    throw new ConfigError(
      "STORAGE_ACCESS_KEY_ID and STORAGE_SECRET_ACCESS_KEY must be set together",
    );
  if (cfg.STORAGE_DRIVER === "memory" && cfg.APP_ENV !== "test")
    throw new ConfigError("STORAGE_DRIVER=memory is for tests only");
  return Object.freeze(cfg);
}
