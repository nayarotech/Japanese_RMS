"use client";
/**
 * One-time links (owner activation, password reset) carry their token in the URL FRAGMENT (`/invite#<token>`):
 * browsers never send fragments to any server, so the token cannot reach proxy or server access logs. The page reads
 * it once, then removes it from the address bar and history; the API receives it only in a POST body.
 */
import { useEffect, useState } from "react";

const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;

/** undefined = not read yet; null = missing/malformed; string = the token. */
export function useLinkToken(): string | null | undefined {
  const [token, setToken] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    const value = window.location.hash.replace(/^#/, "");
    if (value) window.history.replaceState(null, "", window.location.pathname);
    // The effect can run again after the fragment is gone (React Strict Mode re-runs effects in development): an
    // empty fragment then must not overwrite a token already read.
    setToken((prev) => (value ? (TOKEN_RE.test(value) ? value : null) : (prev ?? null)));
  }, []);
  return token;
}
