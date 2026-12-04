"use client";
/**
 * One-time links (owner activation, password reset) carry their token in the URL FRAGMENT (`/invite#<token>`):
 * browsers never send fragments to any server, so the token cannot reach proxy or server access logs. The page reads
 * it once, then removes it from the address bar and history; the API receives it only in a POST body.
 */
import { useEffect, useState } from "react";

const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;

/**
 * The fragment read on this page load. Kept outside React because effects can run more than once per mount (React
 * Strict Mode in development mounts, unmounts and remounts): the first run clears the fragment from the address bar,
 * so a second run must reuse the value instead of reading an empty hash and reporting the link as invalid.
 */
let fragment: string | null = null;

/** undefined = not read yet; null = missing/malformed; string = the token. */
export function useLinkToken(): string | null | undefined {
  const [token, setToken] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    const value = window.location.hash.replace(/^#/, "");
    if (value) {
      fragment = value;
      window.history.replaceState(null, "", window.location.pathname);
    }
    setToken(fragment && TOKEN_RE.test(fragment) ? fragment : null);
  }, []);
  return token;
}
