/**
 * Isolated browser E2E stack (never the developer's servers or databases):
 *   API      http://localhost:4300   database restaurant_platform_e2e, Redis DB 13
 *   RMS web  http://localhost:3200   (restaurant app, built into .next-e2e)
 *   Admin    http://admin.localhost:3300  (Chromium resolves *.localhost to loopback; built into .next-e2e)
 * so a developer's own `next dev` servers (3000 web, 3100 admin, 4000 API) keep running undisturbed.
 */
import { randomBytes } from "node:crypto";

try {
  process.loadEnvFile("../../.env");
} catch {
  /* CI provides the variables */
}

export const API_URL = "http://localhost:4300";
export const RMS_URL = "http://localhost:3200";
export const ADMIN_PORT = 3300;
export const ADMIN_URL = `http://admin.localhost:${String(ADMIN_PORT)}`;
export const E2E_DB = `${(process.env["POSTGRES_DB"] ?? "restaurant_platform").replace(/_e2e$/, "")}_e2e`;
export const E2E_REDIS_DB = 13;

function redisUrl(): string {
  const base = (process.env["REDIS_URL"] ?? "redis://localhost:6379").replace(/\/\d+$/, "");
  return `${base}/${String(E2E_REDIS_DB)}`;
}

// One MFA key per run, shared by the API process and nothing else (the browser never sees it).
process.env["E2E_PLATFORM_MFA_KEY"] ??= randomBytes(32).toString("base64");

/** Environment of the E2E API process (also used for the bootstrap CLI). */
export function apiEnv(): Record<string, string> {
  const base = Object.fromEntries(
    Object.entries(process.env).filter((e): e is [string, string] => typeof e[1] === "string"),
  );
  return {
    ...base,
    APP_ENV: "test",
    NODE_ENV: "test",
    POSTGRES_DB: E2E_DB,
    REDIS_URL: redisUrl(),
    API_PORT: "4300",
    WORKER_HEALTH_PORT: "4301",
    APP_PUBLIC_ORIGINS: RMS_URL,
    RESTAURANT_APP_URL: RMS_URL,
    COOKIE_SECURE: "false",
    LOG_LEVEL: "warn",
    LOG_PRETTY: "false",
    STORAGE_DRIVER: "memory",
    GEOCODER_PROVIDER: "disabled",
    PLATFORM_ADMIN_ENABLED: "true",
    PLATFORM_ADMIN_HOSTS: "admin.localhost",
    PLATFORM_ADMIN_ORIGINS: ADMIN_URL,
    PLATFORM_MFA_KEY: process.env["E2E_PLATFORM_MFA_KEY"] ?? "",
    DATABASE_PLATFORM_USER: process.env["DATABASE_PLATFORM_USER"] ?? "rp_platform",
    DATABASE_PLATFORM_PASSWORD:
      process.env["DATABASE_PLATFORM_PASSWORD"] ?? "local-dev-only-change-me",
    SHUTDOWN_GRACE_PERIOD_MS: "2000",
  };
}

export const redisConnection = () => ({ url: redisUrl(), password: process.env["REDIS_PASSWORD"] });
