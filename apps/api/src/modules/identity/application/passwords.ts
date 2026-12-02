import { hash, verify } from "@node-rs/argon2";

// Argon2id with OWASP-recommended parameters (m=19 MiB, t=2, p=1).
const OPTIONS = { memoryCost: 19456, timeCost: 2, parallelism: 1 } as const;

export function hashPassword(password: string): Promise<string> {
  return hash(password, OPTIONS);
}

export function verifyPassword(passwordHash: string, password: string): Promise<boolean> {
  return verify(passwordHash, password).catch(() => false);
}

/** Used when the email is unknown so response timing does not reveal account existence. */
let dummyHash: Promise<string> | undefined;
export function verifyDummy(password: string): Promise<boolean> {
  dummyHash ??= hash("not-a-real-password-placeholder", OPTIONS);
  return dummyHash.then((h) => verifyPassword(h, password)).then(() => false);
}

export const MIN_PASSWORD_LENGTH = 12;
export const MAX_PASSWORD_LENGTH = 200;

/** Shared password policy for owners, staff and platform operators (length-based, per NIST SP 800-63B). */
export function passwordPolicyProblem(password: string, email: string): string | null {
  if (password.length < MIN_PASSWORD_LENGTH)
    return `at least ${String(MIN_PASSWORD_LENGTH)} characters`;
  if (password.length > MAX_PASSWORD_LENGTH)
    return `at most ${String(MAX_PASSWORD_LENGTH)} characters`;
  if (password.trim().toLowerCase() === email.trim().toLowerCase())
    return "must not be the email address";
  if (new Set(password).size < 4) return "too simple";
  return null;
}
