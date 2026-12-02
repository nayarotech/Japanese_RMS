/**
 * Same-origin bridge from the admin console to the platform API (local development, the browser E2E stack, and any
 * deployment where the load balancer does not route /api/v1/platform/* to the API directly).
 *
 * Security properties (the API's protections are unchanged; this proxy never weakens them):
 * - Only /api/v1/platform/* is reachable through the admin host. Each path segment is re-encoded (no traversal).
 * - The Host header sent upstream is PLATFORM_PUBLIC_HOST from configuration, never the client's Host or
 *   X-Forwarded-Host, so the API's admin-host gate keeps meaning "came through the admin front door".
 * - Only an allow-list of request headers is forwarded (cookie, CSRF, Origin, Idempotency-Key, content type, UA,
 *   and the load balancer's X-Forwarded-For). The browser's Origin reaches the API unchanged, so the API's Origin and
 *   CSRF checks still apply. Responses pass Set-Cookie through (host-only platform cookie on the admin host).
 * - Request bodies are capped (the API itself accepts 64 KB JSON).
 */
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";

export const dynamic = "force-dynamic";

const MAX_BODY_BYTES = 128 * 1024;
const FORWARD_REQUEST_HEADERS = [
  "accept",
  "content-type",
  "cookie",
  "origin",
  "user-agent",
  "x-csrf-token",
  "idempotency-key",
  "x-forwarded-for",
];
const FORWARD_RESPONSE_HEADERS = [
  "content-type",
  "cache-control",
  "retry-after",
  "idempotent-replayed",
];

function misconfigured(): Response {
  return Response.json(
    { error: { code: "admin_proxy_misconfigured", message: "Admin API bridge is not configured" } },
    { status: 503 },
  );
}

async function proxy(
  req: Request,
  ctx: { params: Promise<{ path: string[] }> },
): Promise<Response> {
  const apiUrl = process.env["PLATFORM_API_INTERNAL_URL"];
  const publicHost = process.env["PLATFORM_PUBLIC_HOST"];
  if (!apiUrl || !publicHost) return misconfigured();
  const target = new URL(apiUrl);
  const { path } = await ctx.params;
  const search = new URL(req.url).search;
  const upstreamPath = `/api/v1/platform/${path.map((p) => encodeURIComponent(p)).join("/")}${search}`;

  const headers: Record<string, string> = { host: publicHost };
  for (const name of FORWARD_REQUEST_HEADERS) {
    const value = req.headers.get(name);
    if (value) headers[name] = value;
  }
  let body: Buffer | undefined;
  if (req.method !== "GET" && req.method !== "HEAD") {
    const buf = Buffer.from(await req.arrayBuffer());
    if (buf.length > MAX_BODY_BYTES)
      return Response.json(
        { error: { code: "payload_too_large", message: "Request too large" } },
        { status: 413 },
      );
    body = buf;
    headers["content-length"] = String(buf.length);
  }

  const send = target.protocol === "https:" ? httpsRequest : httpRequest;
  return new Promise<Response>((resolve) => {
    const upstream = send(
      {
        protocol: target.protocol,
        hostname: target.hostname,
        port: target.port,
        method: req.method,
        path: upstreamPath,
        headers,
        timeout: 15_000,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () => {
          const out = new Headers();
          for (const name of FORWARD_RESPONSE_HEADERS) {
            const v = res.headers[name];
            if (typeof v === "string") out.set(name, v);
          }
          for (const cookie of res.headers["set-cookie"] ?? []) out.append("set-cookie", cookie);
          out.set("cache-control", "no-store");
          const status = res.statusCode ?? 502;
          resolve(
            new Response(status === 204 ? null : Buffer.concat(chunks), { status, headers: out }),
          );
        });
      },
    );
    upstream.on("timeout", () => upstream.destroy(new Error("timeout")));
    upstream.on("error", () => {
      resolve(
        Response.json(
          { error: { code: "api_unavailable", message: "The platform API is unavailable" } },
          { status: 502 },
        ),
      );
    });
    if (body) upstream.write(body);
    upstream.end();
  });
}

export { proxy as DELETE, proxy as GET, proxy as PATCH, proxy as POST, proxy as PUT };
