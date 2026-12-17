"use client";
/**
 * The real browser environment for the hardware flows (the tests use ./mock instead) and a hook for "this device
 * as a terminal".
 */
import type { CurrentTerminalResponse, ReceiptDto } from "@restaurant-platform/contracts";
import { useLocale, useTranslations } from "next-intl";
import { useCallback, useEffect, useMemo, useState } from "react";
import { ApiError, staffApi } from "../../lib/api";
import { openDeviceLink } from "../receipt/device";
import { type ReprintMark, renderReceipt } from "../receipt/render";
import type { FlowDeps } from "./flows";
import { queryBytes, writeBytes } from "./serial";

export function useHardwareEnv(): FlowDeps {
  const t = useTranslations();
  const locale = useLocale();
  return useMemo<FlowDeps>(
    () => ({
      api: {
        get: (path) => staffApi.get(path),
        send: (method, path, body) => staffApi.send(method, path, body),
      },
      navigate: openDeviceLink,
      serial: { write: (b) => writeBytes(b), query: (r) => queryBytes(r) },
      sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
      render: (receipt: ReceiptDto, paperMm: number, mark?: ReprintMark) =>
        renderReceipt(receipt, (k, v) => t(k, v), locale, paperMm, mark),
    }),
    [t, locale],
  );
}

/** This device as a registered terminal of the session's branch (null: not registered). */
export function useCurrentTerminal(): {
  current: CurrentTerminalResponse | null;
  loading: boolean;
  reload: () => Promise<void>;
} {
  const [current, setCurrent] = useState<CurrentTerminalResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const reload = useCallback(async () => {
    try {
      setCurrent(await staffApi.get<CurrentTerminalResponse>("/terminals/current"));
    } catch (err) {
      if (
        !(err instanceof ApiError) ||
        err.code === "terminal_not_recognized" ||
        err.status === 403
      )
        setCurrent(null);
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => {
    void reload();
  }, [reload]);
  return { current, loading, reload };
}

/** Translation key for a printer / transport error code (falls back to generic advice). */
export const TROUBLE_CODES = new Set([
  "not_collected",
  "no_confirmation",
  "no_report",
  "not_executed",
  "EPTR_REC_EMPTY",
  "EPTR_COVER_OPEN",
  "410",
  "420",
  "serial_unsupported",
  "serial_not_chosen",
  "serial_not_found",
  "serial_busy",
  "serial_timeout",
  "serial_write_failed",
  "drawer_needs_print",
  "render_failed",
]);

export function troubleKey(code: string | null): string {
  if (!code) return "hardware.trouble.generic";
  const head = /^\d{3}/.exec(code)?.[0];
  if (head && TROUBLE_CODES.has(head)) return `hardware.trouble.${head}`;
  return TROUBLE_CODES.has(code) ? `hardware.trouble.${code}` : "hardware.trouble.generic";
}

/** Translation key for an API error of a hardware request. */
export function hardwareErrorKey(err: unknown): string | null {
  if (!(err instanceof ApiError)) return null;
  const known = [
    "terminal_not_recognized",
    "drawer_unsupported",
    "drawer_pin_unsupported",
    "drawer_needs_print",
    "no_drawer",
    "no_printer",
    "refund_drawer_disabled",
    "not_recoverable",
    "printer_not_found",
    "rate_limited",
    "too_many_terminals",
    "print_in_progress",
    "already_recovered",
    "cannot_confirm",
  ];
  return known.includes(err.code) ? `hardware.errors.${err.code}` : null;
}
