/**
 * Business date of a branch: pure functions, no I/O, the clock is always passed in.
 *
 * A business day is the half-open window [date + cutoff, date + 1 day + cutoff) in the branch's time zone. With the
 * default 04:00 cutoff, a sale at 01:30 on the 6th belongs to the 5th. Every report, guard and close uses these two
 * functions, and `businessDateOf` is DEFINED by window membership, so an instant always lies in the window of the date
 * it is attributed to, also on daylight-saving days (23 h / 25 h windows) and in zones like Asia/Kathmandu (+05:45).
 * The browser's time zone is never involved.
 */
import { addLocalDays, localParts, minutesOfDay, zonedToUtc } from "../../../shared/time/zoned.js";

export interface BusinessDayRules {
  /** IANA zone of the branch (`locations.time_zone`, default Asia/Tokyo). */
  timeZone: string;
  /** Minutes after local midnight at which a new business day starts (`locations.business_day_cutoff`). */
  cutoffMinutes: number;
}

export interface LocalDate {
  year: number;
  month: number;
  day: number;
}

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** "YYYY-MM-DD" -> parts; null when malformed or not a real calendar date. */
export function parseBusinessDate(text: string): LocalDate | null {
  const m = DATE_RE.exec(text);
  if (!m) return null;
  const [year, month, day] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const d = new Date(Date.UTC(year, month - 1, day));
  if (d.getUTCFullYear() !== year || d.getUTCMonth() !== month - 1 || d.getUTCDate() !== day)
    return null;
  return { year, month, day };
}

export function formatBusinessDate(d: LocalDate): string {
  return `${String(d.year).padStart(4, "0")}-${String(d.month).padStart(2, "0")}-${String(d.day).padStart(2, "0")}`;
}

/** The business date `days` after `date` (calendar arithmetic; negative = earlier). */
export function shiftBusinessDate(date: string, days: number): string {
  const d = parseBusinessDate(date);
  if (!d) throw new RangeError(`Invalid business date ${date}`);
  return formatBusinessDate(addLocalDays(d, days));
}

/** PostgreSQL `time` ("04:00:00") -> minutes after midnight. The cutoff must fall inside the day (00:00–23:59). */
export function cutoffMinutesOf(pgTime: string): number {
  const minutes = minutesOfDay(pgTime);
  if (minutes >= 24 * 60) throw new RangeError(`Invalid business-day cutoff ${pgTime}`);
  return minutes;
}

/** The instants [start, end) that belong to `date` at this branch. */
export function businessDayWindow(
  date: string,
  rules: BusinessDayRules,
): { start: Date; end: Date } {
  const d = parseBusinessDate(date);
  if (!d) throw new RangeError(`Invalid business date ${date}`);
  const next = addLocalDays(d, 1);
  return {
    start: zonedToUtc(d.year, d.month, d.day, rules.cutoffMinutes, rules.timeZone),
    end: zonedToUtc(next.year, next.month, next.day, rules.cutoffMinutes, rules.timeZone),
  };
}

/** The business date `instant` belongs to at this branch. */
export function businessDateOf(instant: Date, rules: BusinessDayRules): string {
  const local = localParts(instant, rules.timeZone);
  // Before the cutoff the instant normally belongs to the previous date; the neighbours cover DST edge cases.
  const first = local.minutes < rules.cutoffMinutes ? -1 : 0;
  for (const offset of [first, first === 0 ? -1 : 0, 1, -2]) {
    const date = formatBusinessDate(addLocalDays(local, offset));
    const w = businessDayWindow(date, rules);
    if (instant >= w.start && instant < w.end) return date;
  }
  throw new RangeError(`No business date contains ${instant.toISOString()}`);
}
