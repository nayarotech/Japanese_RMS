/**
 * Public site configuration. Everything here is safe to expose to the browser.
 *
 * NEXT_PUBLIC_SITE_URL        canonical origin of this site            (default https://insyokuten.jp)
 * NEXT_PUBLIC_RMS_LOGIN_URL   where "Restaurant Login" sends the user  (default https://app.insyokuten.jp/login)
 *
 * Both are proposed hostnames; DNS is not assumed to exist. Values are validated so a typo cannot turn the login
 * button into a link to an arbitrary scheme (javascript:, data:, …).
 */

const DEFAULT_SITE_URL = "https://insyokuten.jp";
const DEFAULT_RMS_LOGIN_URL = "https://app.insyokuten.jp/login";

/** Accepts https URLs, and http only for localhost (local development). */
export function safeHttpUrl(value: string | undefined, fallback: string): string {
  if (!value) return fallback;
  try {
    const url = new URL(value);
    const isLocal = url.hostname === "localhost" || url.hostname === "127.0.0.1";
    if (url.protocol === "https:" || (url.protocol === "http:" && isLocal)) {
      return url.href;
    }
  } catch {
    /* fall through */
  }
  return fallback;
}

export const SITE_URL = safeHttpUrl(process.env["NEXT_PUBLIC_SITE_URL"], DEFAULT_SITE_URL).replace(
  /\/$/,
  "",
);
export const RMS_LOGIN_URL = safeHttpUrl(
  process.env["NEXT_PUBLIC_RMS_LOGIN_URL"],
  DEFAULT_RMS_LOGIN_URL,
);

/** Product name as approved for public use. Temporary wordmark until FORRES supplies final assets. */
export const BRAND = {
  name: "insyokuten",
  domain: "insyokuten.jp",
} as const;

export type Locale = "ja" | "en";

/** Maps a locale-neutral path ("/pricing") to the localized path ("/en/pricing"). */
export function localePath(locale: Locale, path: string): string {
  const clean = path === "/" ? "" : path;
  return locale === "ja" ? clean || "/" : `/en${clean}`;
}
