import { fileURLToPath } from "node:url";
import type { NextConfig } from "next";
import createNextIntlPlugin from "next-intl/plugin";

// Local development: share the monorepo root .env (deployed environments inject real env vars).
try {
  process.loadEnvFile("../../.env");
} catch {
  /* not present in CI/production */
}

const withNextIntl = createNextIntlPlugin("./src/i18n/request.ts");
const apiOrigin = process.env["WEB_INTERNAL_API_URL"] ?? "http://localhost:4000";

const config: NextConfig = {
  // Isolated build directory for the browser E2E stack (apps/admin/e2e), so it never collides with a running
  // `next dev` in this app. Unset = the default ".next". That build skips Next's own type check because a running
  // `next dev` rewrites next-env.d.ts concurrently; `pnpm typecheck` remains the authoritative type check.
  ...(process.env["NEXT_DIST_DIR"]
    ? { distDir: process.env["NEXT_DIST_DIR"], typescript: { ignoreBuildErrors: true } }
    : {}),
  output: "standalone",
  // Monorepo: trace files from the repository root so the standalone server includes workspace packages.
  outputFileTracingRoot: fileURLToPath(new URL("../../", import.meta.url)),
  poweredByHeader: false,
  // Do not let the framework write files into the repository at dev time.
  agentRules: false,
  reactStrictMode: true,
  // The floating Next.js dev badge covers the bottom of the sidebar (sign-out) on tablets. Dev-only anyway.
  devIndicators: false,
  // Dev only: let phones on the LAN load dev assets when opening the app by IP (e.g. 192.168.1.95).
  allowedDevOrigins: (process.env["WEB_DEV_ALLOWED_HOSTS"] ?? "")
    .split(",")
    .map((h) => h.trim())
    .filter(Boolean),
  env: {
    NEXT_PUBLIC_SOCKET_URL: process.env.NEXT_PUBLIC_SOCKET_URL ?? "",
    // Delivery-area map tiles (Leaflet). Empty = OpenStreetMap's public tiles, fine for low staff-only traffic.
    NEXT_PUBLIC_MAP_TILE_URL: process.env.NEXT_PUBLIC_MAP_TILE_URL ?? "",
    NEXT_PUBLIC_MAP_ATTRIBUTION: process.env.NEXT_PUBLIC_MAP_ATTRIBUTION ?? "",
    // Address search for the map pickers. Empty = Photon's public instance (fair use); self-host it for production.
    NEXT_PUBLIC_PLACES_URL: process.env.NEXT_PUBLIC_PLACES_URL ?? "",
  },
  // Same-origin contract: the browser calls /api/* on the web origin; Next forwards to the private API.
  // In production the load balancer performs this routing (docs/architecture/01-high-level.md).
  rewrites() {
    return Promise.resolve([{ source: "/api/:path*", destination: `${apiOrigin}/api/:path*` }]);
  },
  headers() {
    const common = [
      { key: "X-Content-Type-Options", value: "nosniff" },
      { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
      // geolocation=(self): "Use my current location" on the delivery/store map pickers, this site only.
      { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(self)" },
    ];
    return Promise.resolve([
      // Nothing may be framed, except the admin live preview of the table screen, by this same site only.
      {
        source: "/((?!t/preview).*)",
        headers: [...common, { key: "X-Frame-Options", value: "DENY" }],
      },
      {
        source: "/t/preview",
        headers: [
          ...common,
          { key: "X-Frame-Options", value: "SAMEORIGIN" },
          { key: "Content-Security-Policy", value: "frame-ancestors 'self'" },
        ],
      },
    ]);
  },
};

export default withNextIntl(config);
