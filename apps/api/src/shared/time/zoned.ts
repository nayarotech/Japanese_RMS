/**
 * Time-zone-aware wall-clock helpers (no business meaning). Pure functions; the clock is always passed in.
 *
 * Used by every schedule calculation (online ordering hours, pickup slots, menu schedules) so the platform has ONE
 * implementation of "what local time is it at this branch" and "which instant is 11:00 on that local date".
 * Times are "HH:MM" (or "HH:MM:SS" as PostgreSQL returns them); "24:00" means the end of the day.
 */

export function minutesOfDay(hhmm: string): number {
  const m = /^(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(hhmm);
  if (!m) throw new RangeError(`Invalid time ${hhmm}`);
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 24 || min > 59 || (h === 24 && min !== 0)) throw new RangeError(`Invalid time ${hhmm}`);
  return h * 60 + min;
}

export function formatMinutes(total: number): string {
  const h = Math.floor(total / 60);
  const m = total % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

export interface LocalParts {
  year: number;
  month: number;
  day: number;
  /** Minutes after local midnight (0..1439). */
  minutes: number;
  /** 0 = Sunday. */
  weekday: number;
}

const formatters = new Map<string, Intl.DateTimeFormat>();
function formatterFor(timeZone: string): Intl.DateTimeFormat {
  let f = formatters.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    formatters.set(timeZone, f);
  }
  return f;
}

/** True when `timeZone` is an IANA zone this runtime knows (e.g. "Asia/Tokyo"). */
export function isValidTimeZone(timeZone: string): boolean {
  try {
    formatterFor(timeZone);
    return true;
  } catch {
    return false;
  }
}

export function localParts(instant: Date, timeZone: string): LocalParts {
  const parts = Object.fromEntries(
    formatterFor(timeZone)
      .formatToParts(instant)
      .map((p) => [p.type, p.value]),
  );
  const year = Number(parts["year"]);
  const month = Number(parts["month"]);
  const day = Number(parts["day"]);
  const hour = Number(parts["hour"]) % 24;
  const minute = Number(parts["minute"]);
  return {
    year,
    month,
    day,
    minutes: hour * 60 + minute,
    weekday: new Date(Date.UTC(year, month - 1, day)).getUTCDay(),
  };
}

/** Offset (ms) of `timeZone` from UTC at `instant`. */
function offsetMs(instant: number, timeZone: string): number {
  const p = formatterFor(timeZone)
    .formatToParts(new Date(instant))
    .reduce<Record<string, string>>((acc, x) => ({ ...acc, [x.type]: x.value }), {});
  const asUtc = Date.UTC(
    Number(p["year"]),
    Number(p["month"]) - 1,
    Number(p["day"]),
    Number(p["hour"]) % 24,
    Number(p["minute"]),
    Number(p["second"]),
  );
  return asUtc - (instant - (instant % 1000));
}

/**
 * The UTC instant of a local wall-clock time (year/month/day + minutes after midnight) in `timeZone`.
 * `minutes` may be >= 1440 (or day may overflow): the date rolls over like `Date.UTC` does.
 */
export function zonedToUtc(
  year: number,
  month: number,
  day: number,
  minutes: number,
  timeZone: string,
): Date {
  const guess = Date.UTC(year, month - 1, day, 0, minutes);
  let result = guess - offsetMs(guess, timeZone);
  const corrected = guess - offsetMs(result, timeZone);
  if (corrected !== result) result = corrected; // crossed a DST boundary
  return new Date(result);
}

/** The local calendar date `offsetDays` after the local date of `instant` (weekday included). */
export function addLocalDays(
  local: Pick<LocalParts, "year" | "month" | "day">,
  offsetDays: number,
): { year: number; month: number; day: number; weekday: number } {
  const d = new Date(Date.UTC(local.year, local.month - 1, local.day + offsetDays));
  return {
    year: d.getUTCFullYear(),
    month: d.getUTCMonth() + 1,
    day: d.getUTCDate(),
    weekday: d.getUTCDay(),
  };
}
