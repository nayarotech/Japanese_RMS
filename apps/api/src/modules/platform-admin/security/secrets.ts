/**
 * Secrets at rest and one-time credentials for platform administration.
 *
 * - TOTP secrets: AES-256-GCM under PLATFORM_MFA_KEY, with the operator id as associated data, so a ciphertext copied
 *   onto another operator's row does not decrypt. Layout: iv(12) | tag(16) | ciphertext.
 * - Recovery codes: 10 × 12 base32 characters (60 bits each), shown once, stored as SHA-256 hashes, single use.
 * - One-time link tokens (setup, invitation, reset): 256-bit random, base64url; only SHA-256 hashes are stored.
 */
import { createCipheriv, createDecipheriv, randomBytes, randomInt } from "node:crypto";
import { sha256 } from "../../../infrastructure/security/tokens.js";

export class SecretBox {
  readonly #key: Buffer;

  constructor(keyBase64: string) {
    const key = Buffer.from(keyBase64, "base64");
    if (key.length !== 32) throw new Error("PLATFORM_MFA_KEY must decode to 32 bytes");
    this.#key = key;
  }

  seal(plaintext: string, associatedData: string): Buffer {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.#key, iv);
    cipher.setAAD(Buffer.from(associatedData));
    const ct = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), ct]);
  }

  open(sealed: Buffer, associatedData: string): string {
    const iv = sealed.subarray(0, 12);
    const tag = sealed.subarray(12, 28);
    const ct = sealed.subarray(28);
    const decipher = createDecipheriv("aes-256-gcm", this.#key, iv);
    decipher.setAAD(Buffer.from(associatedData));
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ct), decipher.final()]).toString("utf8");
  }
}

const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // no 0/O/1/I
export const RECOVERY_CODE_COUNT = 10;

/** Display form XXXX-XXXX-XXXX. */
export function newRecoveryCodes(count = RECOVERY_CODE_COUNT): string[] {
  return Array.from({ length: count }, () => {
    const chars = Array.from({ length: 12 }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]);
    return `${chars.slice(0, 4).join("")}-${chars.slice(4, 8).join("")}-${chars.slice(8).join("")}`;
  });
}

/** Hash of a recovery code as typed (case, spaces and dashes ignored). */
export function recoveryCodeHash(code: string): Buffer {
  return sha256(`recovery:${code.toUpperCase().replace(/[\s-]/g, "")}`);
}

/** 256-bit one-time link token (base64url, 43 chars). */
export function newLinkToken(): string {
  return randomBytes(32).toString("base64url");
}

export const LINK_TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;

export function linkTokenHash(token: string): Buffer {
  return sha256(token);
}
