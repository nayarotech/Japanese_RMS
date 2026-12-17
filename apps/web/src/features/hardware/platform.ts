/**
 * Which printer connections can work on THIS device's browser (docs/hardware/02, "Terminals and browsers"):
 *
 *   cloud (Epson SDP, Star CloudPRNT)   any browser: the printer talks to our server, not to the device.
 *   print dialog                        any browser (no drawer).
 *   PassPRNT, TM Print Assistant, SII   iPad / iPhone / Android only: the maker's app must be installed there and is
 *                                       opened by a URL from a tap.
 *   RawBT                               Android only (an Android app opened by an `intent:` URL).
 *   Web Serial (USB / RS-232 COM port)  Chrome or Edge on a Windows / macOS / Linux / ChromeOS computer, over HTTPS.
 *                                       Not iPadOS Safari, not Firefox, not macOS Safari. Chrome on Android exposes
 *                                       Web Serial for Bluetooth serial only (no wired USB serial), which this product
 *                                       has not verified, so it is refused there.
 * The check is a guard against a register being set up with a connection its own browser cannot drive; detection
 * is from the browser's own description, and anything unrecognised is treated as a computer.
 */
import type { PrinterConnection } from "@restaurant-platform/contracts";

export type PlatformKind = "ios" | "android" | "desktop";

export interface PlatformEnv {
  kind: PlatformKind;
  /** navigator.serial exists and the page is a secure context. */
  serial: boolean;
}

export type UnsupportedReason =
  | "maker_app_mobile_only"
  | "rawbt_android_only"
  | "serial_needs_desktop_chrome"
  | "serial_android_unverified";

export function detectPlatform(
  nav:
    | { userAgent: string; maxTouchPoints?: number; serial?: unknown }
    | undefined = typeof navigator === "undefined" ? undefined : navigator,
  secure: boolean = typeof window !== "undefined" && window.isSecureContext,
): PlatformEnv {
  if (!nav) return { kind: "desktop", serial: false };
  const ua = nav.userAgent;
  const kind: PlatformKind = /Android/i.test(ua)
    ? "android"
    : /iPhone|iPad|iPod/i.test(ua) || (/Macintosh/i.test(ua) && (nav.maxTouchPoints ?? 0) > 1)
      ? "ios" // iPadOS Safari describes itself as a Mac; only the touch screen gives it away.
      : "desktop";
  return { kind, serial: secure && nav.serial !== undefined && nav.serial !== null };
}

/** Whether `connection` can work in this browser; null reason = supported. */
export function connectionSupport(
  connection: PrinterConnection | undefined,
  env: PlatformEnv,
): { ok: boolean; reason: UnsupportedReason | null } {
  const no = (reason: UnsupportedReason) => ({ ok: false, reason });
  switch (connection) {
    case "star_passprnt":
    case "epson_tmassistant":
    case "sii_agent":
      return env.kind === "desktop" ? no("maker_app_mobile_only") : { ok: true, reason: null };
    case "rawbt":
      return env.kind === "android" ? { ok: true, reason: null } : no("rawbt_android_only");
    case "escpos_serial":
      if (env.kind === "android") return no("serial_android_unverified");
      return env.kind === "desktop" && env.serial
        ? { ok: true, reason: null }
        : no("serial_needs_desktop_chrome");
    case "epson_sdp":
    case "star_cloudprnt":
    case "browser":
    case undefined:
      // The printer talks to our server, or the OS prints: any browser.
      return { ok: true, reason: null };
  }
}
