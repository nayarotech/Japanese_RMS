import { defineConfig, devices } from "@playwright/test";
import { ADMIN_PORT, ADMIN_URL, API_URL, RMS_URL, apiEnv } from "./e2e/env";

const base = apiEnv();

export default defineConfig({
  testDir: "./e2e",
  // One shared stack and database: run specs one after another for deterministic state.
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: [["list"], ["html", { open: "never", outputFolder: "playwright-report" }]],
  use: {
    baseURL: ADMIN_URL,
    locale: "ja-JP",
    timezoneId: "Asia/Tokyo",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    permissions: ["clipboard-read", "clipboard-write"],
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: [
    {
      command:
        "pnpm --filter @restaurant-platform/api exec tsx --conditions=development test/e2e-support/start-api.ts",
      url: `${API_URL}/health/ready`,
      env: base,
      reuseExistingServer: false,
      timeout: 120_000,
      stdout: "pipe",
    },
    {
      // The restaurant app, built into its own directory so a running `next dev` is never disturbed.
      command:
        "pnpm --filter @restaurant-platform/web exec sh -c 'next build && next start --port 3200'",
      url: `${RMS_URL}/login`,
      env: {
        ...base,
        NODE_ENV: "production",
        NEXT_DIST_DIR: ".next-e2e",
        WEB_INTERNAL_API_URL: API_URL,
        NEXT_PUBLIC_SOCKET_URL: API_URL,
      },
      reuseExistingServer: false,
      timeout: 300_000,
    },
    {
      // Own port and build directory: a running `next dev` of this app (port 3100, .next) is never disturbed.
      command: `sh -c 'next build && next start --port ${String(ADMIN_PORT)}'`,
      // Node cannot resolve admin.localhost on every OS; the readiness probe uses localhost.
      url: `http://localhost:${String(ADMIN_PORT)}/login`,
      env: {
        ...base,
        NODE_ENV: "production",
        NEXT_DIST_DIR: ".next-e2e",
        PLATFORM_API_INTERNAL_URL: API_URL,
        PLATFORM_PUBLIC_HOST: `admin.localhost:${String(ADMIN_PORT)}`,
      },
      reuseExistingServer: false,
      timeout: 300_000,
    },
  ],
});
