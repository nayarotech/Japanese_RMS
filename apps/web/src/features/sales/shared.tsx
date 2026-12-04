"use client";
/**
 * Shared pieces of the Sales & Close screen. Business dates are plain "YYYY-MM-DD" strings computed by the API in the
 * branch time zone; the browser only shifts and prints them as calendar dates (UTC arithmetic, so the device's own
 * time zone can never move a date). Times are always printed in the branch time zone from the report.
 */
import { useTranslations } from "next-intl";
import type { ReactNode } from "react";
import { ApiError, errorKey } from "../../lib/api";
import { formatYen } from "../../lib/format";

type T = ReturnType<typeof useTranslations>;

function utc(date: string): Date {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, d ?? 1));
}

/** Calendar arithmetic on a business date. */
export function shiftDate(date: string, days: number): string {
  const d = utc(date);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** "2026年12月4日(金)" / "Fri, 4 Dec 2026". */
export function formatBusinessDate(date: string, locale: string, short = false): string {
  return new Intl.DateTimeFormat(locale === "ja" ? "ja-JP" : "en-GB", {
    timeZone: "UTC",
    weekday: "short",
    ...(short
      ? { month: "numeric", day: "numeric" }
      : { year: "numeric", month: "long", day: "numeric" }),
  }).format(utc(date));
}

/** Digits only, at most 10 (the API caps amounts far below that). "" stays empty. */
export function digits(v: string): string {
  return v
    .replace(/[^0-9]/g, "")
    .replace(/^0+(?=\d)/, "")
    .slice(0, 10);
}

/** Error text for the Sales & Close API (screen-specific codes first, then the shared mapping). */
export function salesError(t: T, err: unknown): string {
  if (err instanceof ApiError) {
    switch (err.code) {
      case "report_changed":
        return t("sales.close.reportChanged");
      case "business_day_closed":
        return t("sales.close.alreadyClosed");
      case "opening_float_changed":
        return t("sales.float.changed");
      case "opening_float_required":
        return t("sales.close.needFloat");
      case "unresolved_transactions":
        return t("sales.close.blocked");
      case "report_inconsistent":
        return t("sales.close.integrity", { count: Number(err.details?.["issues"] ?? 1) });
      case "reauth_failed":
        return t("sales.reopen.wrongPassword");
      case "rate_limited":
        return t("sales.reopen.tooMany");
      case "close_changed":
      case "business_day_not_closed":
        return t("sales.reopen.changed");
      case "business_date_in_future":
        return t("sales.future");
    }
  }
  return t(errorKey(err));
}

export function Card({
  title,
  aside,
  children,
  className = "",
  id,
}: {
  title: string;
  aside?: ReactNode;
  children: ReactNode;
  className?: string;
  id?: string;
}) {
  return (
    <section
      aria-labelledby={id ? `${id}-h` : undefined}
      className={`rounded-[16px] border border-line bg-white p-4 ${className}`}
    >
      <div className="mb-3 flex items-baseline justify-between gap-3">
        <h2 id={id ? `${id}-h` : undefined} className="text-[16px] font-bold">
          {title}
        </h2>
        {aside}
      </div>
      {children}
    </section>
  );
}

/** One label / amount row (amounts right-aligned, tabular figures). */
export function Row({
  label,
  value,
  strong = false,
  sub,
  testId,
}: {
  label: ReactNode;
  value: ReactNode;
  strong?: boolean;
  sub?: ReactNode;
  testId?: string;
}) {
  return (
    <div
      className={`flex items-baseline justify-between gap-4 py-2 ${strong ? "text-[16px] font-bold" : "text-[14px]"}`}
    >
      <span className={strong ? "" : "text-ink-2"}>
        {label}
        {sub && <span className="ml-2 text-[12px] font-normal text-muted">{sub}</span>}
      </span>
      <span className="tabular-nums" data-testid={testId}>
        {value}
      </span>
    </div>
  );
}

/**
 * Counted minus expected, shown so nobody can miss it. Fixed semantic colours (not the restaurant's brand colour, which
 * may itself be red or blue): green when even, amber when over (過剰), red when short (不足).
 */
export function Discrepancy({
  yen,
  locale,
  size = "lg",
}: {
  yen: number;
  locale: string;
  size?: "lg" | "sm";
}) {
  const t = useTranslations("sales.cash");
  const tone =
    yen === 0
      ? "border-green-300 bg-green-50 text-green-800"
      : yen > 0
        ? "border-amber-300 bg-amber-50 text-amber-900"
        : "border-red-300 bg-red-50 text-red-800";
  const label = yen === 0 ? t("even") : yen > 0 ? t("over") : t("short");
  const amount = `${yen > 0 ? "+" : yen < 0 ? "−" : "±"}${formatYen(Math.abs(yen), locale)}`;
  return (
    <div
      role="status"
      data-testid="discrepancy"
      data-discrepancy={yen}
      className={`flex items-center justify-between gap-3 rounded-[12px] border ${tone} ${size === "lg" ? "px-4 py-3" : "px-3 py-1.5"}`}
    >
      <span className="leading-tight">
        <span
          className={`block font-medium opacity-80 ${size === "lg" ? "text-[12px]" : "text-[11px]"}`}
        >
          {t("discrepancy")}
        </span>
        <span className={`font-bold ${size === "lg" ? "text-[18px]" : "text-[13px]"}`}>
          {label}
        </span>
      </span>
      <span className={`font-bold tabular-nums ${size === "lg" ? "text-[26px]" : "text-[16px]"}`}>
        {amount}
      </span>
    </div>
  );
}

/** Whole-yen amount input: numeric keypad on tablets, digits only, large right-aligned figures. */
export function YenInput({
  value,
  onChange,
  label,
  large = false,
  readOnly = false,
  autoFocus = false,
  name,
}: {
  value: string;
  onChange: (v: string) => void;
  label: string;
  large?: boolean;
  readOnly?: boolean;
  autoFocus?: boolean;
  name?: string;
}) {
  return (
    <div
      className={`flex items-center rounded-[12px] border border-line bg-white px-3 focus-within:border-ink ${large ? "h-16" : "h-12"} ${readOnly ? "bg-chip" : ""}`}
    >
      <span className={`text-muted ${large ? "text-[24px]" : "text-[16px]"}`} aria-hidden>
        ¥
      </span>
      <input
        name={name}
        aria-label={label}
        inputMode="numeric"
        autoComplete="off"
        // The only field of its step: tablets open the numeric keypad at once.
        autoFocus={autoFocus}
        readOnly={readOnly}
        value={value}
        onChange={(e) => onChange(digits(e.target.value))}
        className={`w-full min-w-0 bg-transparent text-right font-bold tabular-nums outline-none ${large ? "text-[30px]" : "text-[18px]"}`}
      />
    </div>
  );
}
