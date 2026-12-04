import { fileURLToPath } from "node:url";
import type { NextConfig } from "next";
import createNextIntlPlugin from "next-intl/plugin";

const withNextIntl = createNextIntlPlugin("./src/i18n/request.ts");
const isProd = process.env.NODE_ENV === "production";

/**
 * Admin console security headers. The console has no third-party content: everything is same-origin, images are the
 * locally generated enrolment QR code (data: URL). Next.js needs inline scripts for hydration; dev additionally needs
 * eval for fast refresh, so the CSP is applied to production builds (which the browser E2E suite runs).
 */
const CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'self'",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "object-src 'none'",
].join("; ");

const config: NextConfig = {
  // Isolated build directory for the browser E2E stack (e2e/), so it never collides with a running `next dev` of
  // this app. Unset = the default ".next". As in apps/web, that build skips Next's own type check (a running dev
  // server rewrites next-env.d.ts concurrently); `pnpm typecheck` remains the authoritative type check.
  ...(process.env["NEXT_DIST_DIR"]
    ? { distDir: process.env["NEXT_DIST_DIR"], typescript: { ignoreBuildErrors: true } }
    : {}),
  output: "standalone",
  outputFileTracingRoot: fileURLToPath(new URL("../../", import.meta.url)),
  poweredByHeader: false,
  reactStrictMode: true,
  // Hide the floating Next.js dev badge: it covers controls in the bottom-left corner. (Development only.)
  devIndicators: false,
  headers() {
    return Promise.resolve([
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          // One-time setup codes may arrive in the URL fragment; never leak page URLs to other sites.
          { key: "Referrer-Policy", value: "no-referrer" },
          { key: "X-Frame-Options", value: "DENY" },
          {
            key: "Permissions-Policy",
            value: "camera=(), microphone=(), geolocation=(), payment=()",
          },
          { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
          { key: "X-Robots-Tag", value: "noindex, nofollow" },
          ...(isProd ? [{ key: "Content-Security-Policy", value: CSP }] : []),
        ],
      },
    ]);
  },
};

export default withNextIntl(config);
