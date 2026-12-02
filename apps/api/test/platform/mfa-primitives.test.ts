/** TOTP (RFC 6238 / RFC 4226), base32, AES-256-GCM sealing and recovery codes: pure unit tests. */
import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  SecretBox,
  linkTokenHash,
  newLinkToken,
  newRecoveryCodes,
  recoveryCodeHash,
} from "../../src/modules/platform-admin/security/secrets.js";
import {
  base32Decode,
  base32Encode,
  hotp,
  newTotpSecret,
  otpauthUri,
  timeStep,
  totpAt,
  verifyTotp,
} from "../../src/modules/platform-admin/security/totp.js";

// RFC 6238 Appendix B, SHA-1 secret "12345678901234567890", 8 digits.
const RFC_SECRET = base32Encode(Buffer.from("12345678901234567890"));
const RFC_VECTORS: [number, string][] = [
  [59, "94287082"],
  [1111111109, "07081804"],
  [1111111111, "14050471"],
  [1234567890, "89005924"],
  [2000000000, "69279037"],
  [20000000000, "65353130"],
];

describe("TOTP", () => {
  it.each(RFC_VECTORS)("RFC 6238 vector at T=%i", (seconds, expected) => {
    expect(totpAt(RFC_SECRET, new Date(seconds * 1000), 8)).toBe(expected);
  });

  it("RFC 4226 HOTP vectors (counter 0..2)", () => {
    const key = Buffer.from("12345678901234567890");
    expect([0, 1, 2].map((c) => hotp(key, c))).toEqual(["755224", "287082", "359152"]);
  });

  it("base32 round-trips arbitrary bytes and generated secrets are 160-bit", () => {
    for (let i = 0; i < 20; i++) {
      const bytes = randomBytes(1 + i);
      expect(base32Decode(base32Encode(bytes)).equals(bytes)).toBe(true);
    }
    expect(base32Decode(newTotpSecret())).toHaveLength(20);
    expect(() => base32Decode("not*base32")).toThrow();
  });

  it("accepts the current step and ±1 step only, and returns the matched step", () => {
    const secret = newTotpSecret();
    const now = new Date("2026-12-02T03:00:15Z");
    const step = timeStep(now);
    expect(verifyTotp(secret, totpAt(secret, now), now, null)).toBe(step);
    expect(verifyTotp(secret, totpAt(secret, new Date(now.getTime() - 30_000)), now, null)).toBe(
      step - 1,
    );
    expect(verifyTotp(secret, totpAt(secret, new Date(now.getTime() + 30_000)), now, null)).toBe(
      step + 1,
    );
    expect(
      verifyTotp(secret, totpAt(secret, new Date(now.getTime() - 90_000)), now, null),
    ).toBeNull();
    expect(verifyTotp(secret, "12345", now, null)).toBeNull();
    expect(verifyTotp(secret, "abcdef", now, null)).toBeNull();
  });

  it("refuses a code at or before the last used step (replay protection)", () => {
    const secret = newTotpSecret();
    const now = new Date();
    const code = totpAt(secret, now);
    const step = verifyTotp(secret, code, now, null);
    expect(step).not.toBeNull();
    expect(verifyTotp(secret, code, now, step)).toBeNull();
    expect(
      verifyTotp(secret, totpAt(secret, new Date(now.getTime() - 30_000)), now, step),
    ).toBeNull();
  });

  it("builds an otpauth URI for authenticator apps", () => {
    const uri = otpauthUri("JBSWY3DPEHPK3PXP", "ops@example.jp", "Platform Admin");
    expect(uri).toMatch(/^otpauth:\/\/totp\/Platform%20Admin%3Aops%40example\.jp\?/);
    expect(uri).toContain("secret=JBSWY3DPEHPK3PXP");
    expect(uri).toContain("digits=6");
    expect(uri).toContain("period=30");
  });
});

describe("secret sealing (AES-256-GCM)", () => {
  const box = new SecretBox(randomBytes(32).toString("base64"));

  it("round-trips, uses a fresh IV, and binds the ciphertext to its owner", () => {
    const a = box.seal("JBSWY3DPEHPK3PXP", "platform-operator:1");
    const b = box.seal("JBSWY3DPEHPK3PXP", "platform-operator:1");
    expect(a.equals(b)).toBe(false);
    expect(a.toString("utf8")).not.toContain("JBSWY3DPEHPK3PXP");
    expect(box.open(a, "platform-operator:1")).toBe("JBSWY3DPEHPK3PXP");
    // Copied onto another operator's row: does not decrypt.
    expect(() => box.open(a, "platform-operator:2")).toThrow();
  });

  it("detects tampering and refuses the wrong key", () => {
    const sealed = box.seal("secret", "aad");
    const tampered = Buffer.from(sealed);
    tampered[tampered.length - 1] = (tampered[tampered.length - 1] ?? 0) ^ 1;
    expect(() => box.open(tampered, "aad")).toThrow();
    const other = new SecretBox(randomBytes(32).toString("base64"));
    expect(() => other.open(sealed, "aad")).toThrow();
  });

  it("requires a 32-byte key", () => {
    expect(() => new SecretBox(randomBytes(16).toString("base64"))).toThrow(/32 bytes/);
  });
});

describe("recovery codes and link tokens", () => {
  it("issues 10 distinct, readable codes; the hash ignores case and dashes", () => {
    const codes = newRecoveryCodes();
    expect(codes).toHaveLength(10);
    expect(new Set(codes).size).toBe(10);
    for (const c of codes)
      expect(c).toMatch(/^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
    const c = codes[0]!;
    expect(recoveryCodeHash(c.toLowerCase().replace(/-/g, " ")).equals(recoveryCodeHash(c))).toBe(
      true,
    );
    expect(recoveryCodeHash(c).equals(recoveryCodeHash(codes[1]!))).toBe(false);
  });

  it("link tokens are 256-bit base64url and stored only as SHA-256", () => {
    const t = newLinkToken();
    expect(t).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(linkTokenHash(t)).toHaveLength(32);
    expect(linkTokenHash(t).toString("base64url")).not.toBe(t);
  });
});
