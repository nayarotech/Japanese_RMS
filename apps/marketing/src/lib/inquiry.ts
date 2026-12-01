import "server-only";
import { createHmac } from "node:crypto";
import { z } from "zod";

/**
 * Contact / demo-request handling. The marketing site stores nothing: a valid inquiry is forwarded to a
 * configurable HTTPS webhook (CRM, ticketing, or an email relay chosen by FORRES).
 *
 *   INQUIRY_WEBHOOK_URL     https endpoint that receives the inquiry as JSON. Unset = form reports "not configured".
 *   INQUIRY_WEBHOOK_SECRET  optional; when set, requests carry X-Inquiry-Signature: sha256=HMAC(timestamp + "." + body)
 *   TRUST_PROXY             "1" behind a load balancer that sets X-Forwarded-For (used for per-IP rate limits).
 */

export const TOPICS = ["demo", "pricing", "qr", "online", "other"] as const;
export const STORES = ["1", "2-5", "6+"] as const;

export const inquirySchema = z.object({
  company: z.string().trim().min(1).max(120),
  name: z.string().trim().min(1).max(80),
  email: z.email().max(254),
  phone: z
    .string()
    .trim()
    .max(30)
    .regex(/^[0-9+\-() ]*$/)
    .default(""),
  stores: z.enum(STORES).optional(),
  topics: z.array(z.enum(TOPICS)).max(TOPICS.length).default([]),
  message: z.string().trim().max(2000).default(""),
  consent: z.literal(true),
  locale: z.enum(["ja", "en"]),
  /** Honeypot: hidden from people, filled in by naive bots. */
  website: z.string().max(200).default(""),
  /** When the form was rendered (ms since epoch); submissions faster than a person can type are dropped. */
  startedAt: z.number().int().nonnegative(),
});

export type Inquiry = z.infer<typeof inquirySchema>;

export const MIN_FILL_MS = 3000;
export const MAX_BODY_BYTES = 10_000;

/** True when the submission looks automated; it is acknowledged but silently dropped. */
export function looksAutomated(input: Inquiry, now = Date.now()): boolean {
  return (
    input.website.length > 0 ||
    now - input.startedAt < MIN_FILL_MS ||
    input.startedAt > now + 60_000
  );
}

/* ------------------------------------------------------------ rate limit */

/**
 * Fixed-window limiter kept in process memory. With several replicas each instance counts separately, so the
 * effective limit is per instance; put a shared limiter (WAF / Redis) in front for strict global limits.
 */
export class RateLimiter {
  private hits = new Map<string, { count: number; resetAt: number }>();
  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
  ) {}

  take(key: string, now = Date.now()): boolean {
    const entry = this.hits.get(key);
    if (!entry || entry.resetAt <= now) {
      this.hits.set(key, { count: 1, resetAt: now + this.windowMs });
      if (this.hits.size > 10_000) this.prune(now);
      return true;
    }
    if (entry.count >= this.limit) return false;
    entry.count += 1;
    return true;
  }

  private prune(now: number) {
    for (const [k, v] of this.hits) if (v.resetAt <= now) this.hits.delete(k);
  }
}

export const perIpLimiter = new RateLimiter(5, 10 * 60_000);
export const globalLimiter = new RateLimiter(60, 60 * 60_000);

export function clientIp(headers: Headers): string {
  if (process.env["TRUST_PROXY"] !== "1") return "unknown";
  return headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
}

/* -------------------------------------------------------------- delivery */

export type DeliveryResult = "sent" | "not_configured" | "failed";

export function webhookUrl(): URL | null {
  const raw = process.env["INQUIRY_WEBHOOK_URL"];
  if (!raw) return null;
  try {
    const url = new URL(raw);
    return url.protocol === "https:" ? url : null;
  } catch {
    return null;
  }
}

export function sign(secret: string, timestamp: string, body: string): string {
  return `sha256=${createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex")}`;
}

export async function deliver(
  input: Inquiry,
  fetchImpl: typeof fetch = fetch,
): Promise<DeliveryResult> {
  const url = webhookUrl();
  if (!url) return "not_configured";

  // Forward only what the person typed; anti-abuse fields stay here.
  const body = JSON.stringify({
    type: "inquiry",
    receivedAt: new Date().toISOString(),
    locale: input.locale,
    company: input.company,
    name: input.name,
    email: input.email,
    phone: input.phone,
    stores: input.stores ?? null,
    topics: input.topics,
    message: input.message,
  });
  const timestamp = String(Math.floor(Date.now() / 1000));
  const headers: Record<string, string> = {
    "content-type": "application/json",
    "x-inquiry-timestamp": timestamp,
  };
  const secret = process.env["INQUIRY_WEBHOOK_SECRET"];
  if (secret) headers["x-inquiry-signature"] = sign(secret, timestamp, body);

  try {
    const res = await fetchImpl(url, {
      method: "POST",
      headers,
      body,
      signal: AbortSignal.timeout(8000),
      redirect: "error",
    });
    return res.ok ? "sent" : "failed";
  } catch {
    return "failed";
  }
}
