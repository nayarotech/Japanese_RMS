import { afterEach, describe, expect, it, vi } from "vitest";
import {
  MIN_FILL_MS,
  RateLimiter,
  deliver,
  inquirySchema,
  looksAutomated,
  sign,
  webhookUrl,
  type Inquiry,
} from "./inquiry";
import { localePath, safeHttpUrl } from "./site";

const NOW = 1_800_000_000_000;

function valid(overrides: Record<string, unknown> = {}) {
  return {
    company: "デモ食堂",
    name: "山田",
    email: "owner@example.test",
    phone: "03-0000-0000",
    stores: "1",
    topics: ["demo"],
    message: "デモを希望します。",
    consent: true,
    locale: "ja",
    website: "",
    startedAt: NOW - 20_000,
    ...overrides,
  };
}

describe("inquirySchema", () => {
  it("accepts a complete inquiry", () => {
    expect(inquirySchema.safeParse(valid()).success).toBe(true);
  });

  it("requires consent, a name, a company and a valid email", () => {
    for (const bad of [
      { consent: false },
      { name: "  " },
      { company: "" },
      { email: "not-an-email" },
    ]) {
      expect(inquirySchema.safeParse(valid(bad)).success).toBe(false);
    }
  });

  it("rejects unexpected values and oversized text", () => {
    expect(inquirySchema.safeParse(valid({ topics: ["<script>"] })).success).toBe(false);
    expect(inquirySchema.safeParse(valid({ stores: "100" })).success).toBe(false);
    expect(inquirySchema.safeParse(valid({ phone: "call me" })).success).toBe(false);
    expect(inquirySchema.safeParse(valid({ message: "x".repeat(2001) })).success).toBe(false);
  });
});

describe("looksAutomated", () => {
  const parse = (o: Record<string, unknown>) => inquirySchema.parse(valid(o));

  it("flags a filled honeypot", () => {
    expect(looksAutomated(parse({ website: "http://spam.example" }), NOW)).toBe(true);
  });

  it("flags submissions faster than a person can type", () => {
    expect(looksAutomated(parse({ startedAt: NOW - (MIN_FILL_MS - 1) }), NOW)).toBe(true);
    expect(looksAutomated(parse({ startedAt: NOW + 120_000 }), NOW)).toBe(true);
  });

  it("lets a normal submission through", () => {
    expect(looksAutomated(parse({}), NOW)).toBe(false);
  });
});

describe("RateLimiter", () => {
  it("allows up to the limit per window, then blocks until the window resets", () => {
    const rl = new RateLimiter(2, 1000);
    expect(rl.take("ip", 0)).toBe(true);
    expect(rl.take("ip", 10)).toBe(true);
    expect(rl.take("ip", 20)).toBe(false);
    expect(rl.take("other", 20)).toBe(true);
    expect(rl.take("ip", 1001)).toBe(true);
  });
});

describe("deliver", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  const inquiry = inquirySchema.parse(valid()) satisfies Inquiry;

  it("reports not_configured without a webhook, and never calls out", async () => {
    vi.stubEnv("INQUIRY_WEBHOOK_URL", "");
    const fetchImpl = vi.fn<typeof fetch>();
    expect(await deliver(inquiry, fetchImpl)).toBe("not_configured");
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("refuses non-https webhook URLs", () => {
    vi.stubEnv("INQUIRY_WEBHOOK_URL", "http://hooks.example.test/inquiry");
    expect(webhookUrl()).toBeNull();
  });

  it("posts only the person's fields, signed when a secret is set", async () => {
    vi.stubEnv("INQUIRY_WEBHOOK_URL", "https://hooks.example.test/inquiry");
    vi.stubEnv("INQUIRY_WEBHOOK_SECRET", "test-secret");
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 204 }));

    expect(await deliver(inquiry, fetchImpl)).toBe("sent");
    const [, init] = fetchImpl.mock.calls[0] ?? [];
    const sent = typeof init?.body === "string" ? init.body : "";
    const body = JSON.parse(sent) as Record<string, unknown>;
    expect(body).toMatchObject({
      company: "デモ食堂",
      email: "owner@example.test",
      topics: ["demo"],
    });
    expect(body).not.toHaveProperty("website");
    expect(body).not.toHaveProperty("startedAt");

    const headers = init?.headers as Record<string, string>;
    expect(headers["x-inquiry-signature"]).toBe(
      sign("test-secret", headers["x-inquiry-timestamp"] ?? "", sent),
    );
  });

  it("reports failure when the webhook errors", async () => {
    vi.stubEnv("INQUIRY_WEBHOOK_URL", "https://hooks.example.test/inquiry");
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 500 }));
    expect(await deliver(inquiry, fetchImpl)).toBe("failed");
  });
});

describe("site URLs", () => {
  it("only accepts https, or http on localhost, for the login link", () => {
    const fb = "https://app.insyokuten.jp/login";
    expect(safeHttpUrl("https://app.example.test/login", fb)).toBe(
      "https://app.example.test/login",
    );
    expect(safeHttpUrl("http://localhost:3000/login", fb)).toBe("http://localhost:3000/login");
    expect(safeHttpUrl("http://app.example.test/login", fb)).toBe(fb);
    expect(safeHttpUrl("javascript:alert(1)", fb)).toBe(fb);
    expect(safeHttpUrl(undefined, fb)).toBe(fb);
  });

  it("maps paths to each language", () => {
    expect(localePath("ja", "/")).toBe("/");
    expect(localePath("en", "/")).toBe("/en");
    expect(localePath("ja", "/pricing")).toBe("/pricing");
    expect(localePath("en", "/pricing")).toBe("/en/pricing");
  });
});
