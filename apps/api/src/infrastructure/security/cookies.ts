import type { CookieOptions } from "express";

export interface CookieNames {
  staff: string;
  guest: string;
  /** Platform operator session: its own name, host-only, never accepted by restaurant routes (and vice versa). */
  platform: string;
}

/** `__Host-` prefix requires Secure; plain-HTTP localhost development uses unprefixed names. */
export function cookieNames(secure: boolean): CookieNames {
  return secure
    ? { staff: "__Host-rp_sid", guest: "__Host-rp_gsid", platform: "__Host-rp_psid" }
    : { staff: "rp_sid", guest: "rp_gsid", platform: "rp_psid" };
}

export function sessionCookieOptions(secure: boolean, maxAgeMs: number): CookieOptions {
  return { httpOnly: true, secure, sameSite: "lax", path: "/", maxAge: maxAgeMs };
}

/** Platform cookie: SameSite=Strict (the admin app never needs cross-site navigation with credentials). */
export function platformCookieOptions(secure: boolean, maxAgeMs: number): CookieOptions {
  return { httpOnly: true, secure, sameSite: "strict", path: "/", maxAge: maxAgeMs };
}
