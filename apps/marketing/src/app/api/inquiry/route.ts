import {
  MAX_BODY_BYTES,
  clientIp,
  deliver,
  globalLimiter,
  inquirySchema,
  looksAutomated,
  perIpLimiter,
} from "@/lib/inquiry";

export const dynamic = "force-dynamic";

const json = (status: number, body: Record<string, unknown>) =>
  Response.json(body, { status, headers: { "cache-control": "no-store" } });

/** Same-origin only: browsers send Origin on POST; reject cross-site form posts. */
function sameOrigin(req: Request): boolean {
  const origin = req.headers.get("origin");
  if (!origin) return false;
  const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host");
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

export async function POST(req: Request): Promise<Response> {
  if (!sameOrigin(req)) return json(403, { error: "forbidden" });
  if (!req.headers.get("content-type")?.startsWith("application/json"))
    return json(415, { error: "unsupported" });

  const raw = await req.text();
  if (raw.length > MAX_BODY_BYTES) return json(413, { error: "too_large" });

  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return json(400, { error: "invalid" });
  }

  const parsed = inquirySchema.safeParse(data);
  if (!parsed.success) {
    const fields = [...new Set(parsed.error.issues.map((i) => String(i.path[0] ?? "")))].filter(
      Boolean,
    );
    return json(422, { error: "validation", fields });
  }

  if (!perIpLimiter.take(clientIp(req.headers)) || !globalLimiter.take("all")) {
    return json(429, { error: "rate_limited" });
  }

  // Bots get a normal-looking success so they do not adapt; nothing is forwarded.
  if (looksAutomated(parsed.data)) return json(200, { ok: true });

  const result = await deliver(parsed.data);
  if (result === "sent") return json(200, { ok: true });
  if (result === "not_configured") return json(503, { error: "not_configured" });
  return json(502, { error: "delivery_failed" });
}
