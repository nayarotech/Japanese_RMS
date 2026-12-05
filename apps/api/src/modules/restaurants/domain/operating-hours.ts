/**
 * Branch operating hours (the restaurant's opening hours): pure validation and evaluation, no I/O.
 *
 * Same conventions as menu schedules (one implementation of window maths, reused from `menus/domain/availability`):
 * a period belongs to the weekday it STARTS on, is start-inclusive / end-exclusive, "24:00" means midnight, and an end
 * at or before the start means it ends the NEXT day (Friday 17:00–01:00). A special day (holiday closure or special
 * hours) replaces the weekly periods of that one date; an overnight period of the previous day still runs into it.
 *
 * Operating hours are informational in Phase 3A: no ordering channel is refused because of them (that policy is not
 * approved). Menu availability and online-ordering hours keep their own, unchanged rules.
 */
import { addLocalDays, localParts, minutesOfDay } from "../../../shared/time/zoned.js";
import { type WindowProblem, validateMenuWindows } from "../../menus/domain/availability.js";

const DAY = 24 * 60;
/** A day has at most this many opening periods (lunch, tea, dinner, late night… is already four). */
export const MAX_PERIODS_PER_DAY = 6;

export interface Period {
  /** "HH:MM". */
  startTime: string;
  /** "HH:MM"; "24:00" = midnight; <= startTime = next day. */
  endTime: string;
}
export interface WeeklyPeriod extends Period {
  /** 0 = Sunday … 6 = Saturday: the day the period starts on. */
  dayOfWeek: number;
}
export interface SpecialDay {
  /** Local date "YYYY-MM-DD". */
  date: string;
  closed: boolean;
  periods: readonly Period[];
}

export type HoursProblem = WindowProblem | "too_many_periods" | "special_day_without_hours";

export function validateWeekly(periods: readonly WeeklyPeriod[]): HoursProblem | null {
  for (let d = 0; d < 7; d++)
    if (periods.filter((p) => p.dayOfWeek === d).length > MAX_PERIODS_PER_DAY)
      return "too_many_periods";
  // Overlaps are checked across the whole week, so Friday 17:00–01:00 may not overlap Saturday 00:30–02:00.
  return validateMenuWindows(periods.map((p) => ({ ...p, isActive: true })));
}

export function validateSpecialDay(
  day: Pick<SpecialDay, "closed" | "periods">,
): HoursProblem | null {
  if (day.closed) return day.periods.length > 0 ? "special_day_without_hours" : null;
  if (day.periods.length === 0) return "special_day_without_hours";
  if (day.periods.length > MAX_PERIODS_PER_DAY) return "too_many_periods";
  return validateMenuWindows(day.periods.map((p) => ({ ...p, dayOfWeek: 0, isActive: true })));
}

/** [start, end) in minutes after midnight of the start day (end > 1440 for overnight periods). */
function span(p: Period): [number, number] {
  const start = minutesOfDay(p.startTime);
  const end = minutesOfDay(p.endTime);
  return [start, end <= start ? end + DAY : end];
}

const dateKey = (d: { year: number; month: number; day: number }) =>
  `${String(d.year)}-${String(d.month).padStart(2, "0")}-${String(d.day).padStart(2, "0")}`;

export interface DaySchedule {
  date: string;
  source: "weekly" | "special";
  closed: boolean;
  periods: Period[];
}

/** The periods that START on `date`: the special day's if there is one, otherwise that weekday's weekly periods. */
export function scheduleFor(
  date: { year: number; month: number; day: number; weekday: number },
  weekly: readonly WeeklyPeriod[],
  specials: ReadonlyMap<string, SpecialDay>,
): DaySchedule {
  const key = dateKey(date);
  const special = specials.get(key);
  if (special)
    return {
      date: key,
      source: "special",
      closed: special.closed,
      periods: special.closed ? [] : [...special.periods],
    };
  const periods = weekly
    .filter((p) => p.dayOfWeek === date.weekday)
    .map(({ startTime, endTime }) => ({ startTime, endTime }))
    .sort((a, b) => minutesOfDay(a.startTime) - minutesOfDay(b.startTime));
  return { date: key, source: "weekly", closed: periods.length === 0, periods };
}

export interface OperatingStatus {
  /** Whether the branch is within its published opening hours at `instant` (branch local time). */
  open: boolean;
  today: DaySchedule;
}

export function operatingStatusAt(
  weekly: readonly WeeklyPeriod[],
  specials: ReadonlyMap<string, SpecialDay>,
  instant: Date,
  timeZone: string,
): OperatingStatus {
  const local = localParts(instant, timeZone);
  const today = scheduleFor(addLocalDays(local, 0), weekly, specials);
  const yesterday = scheduleFor(addLocalDays(local, -1), weekly, specials);
  const m = local.minutes;
  const open =
    today.periods.some((p) => {
      const [s, e] = span(p);
      return s <= m && m < Math.min(e, DAY);
    }) ||
    yesterday.periods.some((p) => {
      const [, e] = span(p);
      return e > DAY && m < e - DAY;
    });
  return { open, today };
}
