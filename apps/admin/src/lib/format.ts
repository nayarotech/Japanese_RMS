/** Display helpers. All dates are shown in Japan time; values from the API are rendered as text (never as HTML). */
export function formatDateTime(value: string | null | undefined, locale: string): string {
  if (!value) return "—";
  return new Intl.DateTimeFormat(locale === "en" ? "en-GB" : "ja-JP", {
    timeZone: "Asia/Tokyo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(value));
}

export function formatDate(value: string | null | undefined, locale: string): string {
  if (!value) return "—";
  return new Intl.DateTimeFormat(locale === "en" ? "en-GB" : "ja-JP", {
    timeZone: "Asia/Tokyo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(value));
}

export function shortId(id: string): string {
  return id.slice(0, 8);
}

export const FEATURE_KEYS = [
  "table_management",
  "dine_in_pos",
  "table_qr_ordering",
  "kitchen_workflow",
  "cash_checkout",
  "online_ordering",
  "pickup_ordering",
  "delivery_management",
] as const;

/** JST date (yyyy-mm-dd) -> ISO timestamp at 00:00 JST. */
export function jstStartOfDay(date: string): string {
  return `${date}T00:00:00+09:00`;
}
