/**
 * Menu availability rules: which named menus (Lunch, Dinner, All-Day, custom) are orderable at an instant.
 * Pure functions: the clock, the branch time zone and the channel's operating hours are always passed in.
 *
 * Semantics (docs/architecture/19-menu-scheduling.md):
 *  - Every evaluation happens on the BRANCH's local wall clock (IANA time zone), never the customer's clock.
 *  - A schedule window belongs to the weekday it STARTS on and is start-inclusive, end-exclusive:
 *    11:00 <= t < 15:00. At exactly 15:00 the window no longer applies.
 *  - `end <= start` means the window ends on the FOLLOWING day (overnight), e.g. Fri 18:00–02:00 covers
 *    Friday 18:00 up to (not including) Saturday 02:00. "24:00" ends at midnight of the same day.
 *  - Menu type (lunch/dinner/all_day/custom) is only a label. Behaviour comes from `availabilityMode`:
 *      "scheduled"        available inside its own active weekly windows;
 *      "operating_hours"  available whenever the ordering channel is operating. For online channels that is the
 *                         branch's online ordering hours; for dine-in there are no configured hours (`null`), so the
 *                         menu follows the dining session (an open table can always order from it).
 *  - Inactive menus and inactive windows never apply.
 */
import { addLocalDays, localParts, minutesOfDay, zonedToUtc } from "../../../shared/time/zoned.js";

export const MENU_TYPES = ["breakfast", "lunch", "dinner", "all_day", "custom"] as const;
export type MenuType = (typeof MENU_TYPES)[number];

export const AVAILABILITY_MODES = ["operating_hours", "scheduled"] as const;
export type AvailabilityMode = (typeof AVAILABILITY_MODES)[number];

export const ORDERING_CONTEXTS = [
  "DINE_IN_QR",
  "STAFF_POS",
  "ONLINE_PICKUP",
  "ONLINE_DELIVERY",
] as const;
export type OrderingContext = (typeof ORDERING_CONTEXTS)[number];

export const MAX_WINDOWS_PER_MENU = 42;
const DAY = 1440;
const WEEK = 7 * DAY;
/** How far ahead transitions are searched (a little over a week covers every weekly pattern). */
const HORIZON_DAYS = 8;

export interface ScheduleWindow {
  /** 0 = Sunday … 6 = Saturday: the day the window starts on. */
  dayOfWeek: number;
  /** "HH:MM" (or "HH:MM:SS"). */
  startTime: string;
  /** "HH:MM"; "24:00" = midnight; <= startTime = next day (overnight). */
  endTime: string;
  isActive: boolean;
}

export interface MenuDefinition {
  id: string;
  isActive: boolean;
  availabilityMode: AvailabilityMode;
  windows: readonly ScheduleWindow[];
}

/** Channel operating hours (same shape as online ordering hours). Windows never cross midnight. */
export interface OperatingWindow {
  weekday: number;
  opensAt: string;
  closesAt: string;
}
/** `null` = the channel has no configured hours (dine-in): operating-hours menus are not time-limited. */
export type OperatingHours = readonly OperatingWindow[] | null;

export function isOvernight(w: Pick<ScheduleWindow, "startTime" | "endTime">): boolean {
  return minutesOfDay(w.endTime) <= minutesOfDay(w.startTime);
}

/** [start, end) in minutes after midnight of the start day (end may exceed 1440 for overnight windows). */
function span(w: Pick<ScheduleWindow, "startTime" | "endTime">): [number, number] {
  const start = minutesOfDay(w.startTime);
  const end = minutesOfDay(w.endTime);
  return [start, end <= start ? end + DAY : end];
}

function windowCovers(w: ScheduleWindow, weekday: number, minutes: number): boolean {
  if (!w.isActive) return false;
  const [start, end] = span(w);
  if (w.dayOfWeek === weekday && start <= minutes && minutes < Math.min(end, DAY)) return true;
  // The tail of an overnight window that started yesterday.
  return end > DAY && (w.dayOfWeek + 1) % 7 === weekday && minutes < end - DAY;
}

function hoursCover(hours: readonly OperatingWindow[], weekday: number, minutes: number): boolean {
  return hours.some(
    (h) =>
      h.weekday === weekday &&
      minutesOfDay(h.opensAt) <= minutes &&
      minutes < minutesOfDay(h.closesAt),
  );
}

export function isMenuAvailableAt(
  menu: MenuDefinition,
  instant: Date,
  timeZone: string,
  operatingHours: OperatingHours,
): boolean {
  if (!menu.isActive) return false;
  const local = localParts(instant, timeZone);
  if (menu.availabilityMode === "operating_hours") {
    return operatingHours === null || hoursCover(operatingHours, local.weekday, local.minutes);
  }
  return menu.windows.some((w) => windowCovers(w, local.weekday, local.minutes));
}

/** Every instant (sorted, unique) at which some window or operating-hours window starts or ends, near `instant`. */
function boundaries(
  menus: readonly MenuDefinition[],
  instant: Date,
  timeZone: string,
  operatingHours: OperatingHours,
): number[] {
  const today = localParts(instant, timeZone);
  const out = new Set<number>();
  const add = (date: { year: number; month: number; day: number }, minutes: number) =>
    out.add(zonedToUtc(date.year, date.month, date.day, minutes, timeZone).getTime());
  const usesHours = menus.some((m) => m.isActive && m.availabilityMode === "operating_hours");
  for (let d = -1; d <= HORIZON_DAYS; d++) {
    const date = addLocalDays(today, d);
    for (const m of menus) {
      if (!m.isActive || m.availabilityMode !== "scheduled") continue;
      for (const w of m.windows) {
        if (!w.isActive || w.dayOfWeek !== date.weekday) continue;
        const [start, end] = span(w);
        add(date, start);
        add(date, end);
      }
    }
    if (usesHours && operatingHours) {
      for (const h of operatingHours) {
        if (h.weekday !== date.weekday) continue;
        add(date, minutesOfDay(h.opensAt));
        add(date, minutesOfDay(h.closesAt));
      }
    }
  }
  return [...out].filter((t) => t > instant.getTime()).sort((a, b) => a - b);
}

export interface MenuAvailability {
  menuId: string;
  isAvailable: boolean;
  /** Available now: when it stops (null = not within the next week). */
  availableUntil: Date | null;
  /** Unavailable now: when it next starts (null = not within the next week). */
  nextAvailableAt: Date | null;
}

export interface AvailabilityResult {
  menus: MenuAvailability[];
  /** The first instant after `instant` at which the set of available menus changes (null = none within a week). */
  nextChangeAt: Date | null;
}

/** Resolves every menu at `instant`, plus the transition times clients use to refresh exactly at a boundary. */
export function resolveAvailability(
  menus: readonly MenuDefinition[],
  instant: Date,
  timeZone: string,
  operatingHours: OperatingHours,
): AvailabilityResult {
  const at = (m: MenuDefinition, t: number) =>
    isMenuAvailableAt(m, new Date(t), timeZone, operatingHours);
  const points = boundaries(menus, instant, timeZone, operatingHours);
  const now = instant.getTime();
  const result = menus.map((m) => {
    const isAvailable = at(m, now);
    const flip = points.find((t) => at(m, t) !== isAvailable);
    return {
      menuId: m.id,
      isAvailable,
      availableUntil: isAvailable && flip !== undefined ? new Date(flip) : null,
      nextAvailableAt: !isAvailable && flip !== undefined ? new Date(flip) : null,
    };
  });
  const flips = result
    .flatMap((r) => [r.availableUntil, r.nextAvailableAt])
    .filter((d): d is Date => d !== null)
    .map((d) => d.getTime());
  return {
    menus: result,
    nextChangeAt: flips.length > 0 ? new Date(Math.min(...flips)) : null,
  };
}

// ---------------------------------------------------------------- validation

export type WindowProblem =
  "too_many_windows" | "invalid_weekday" | "invalid_time" | "empty_window" | "overlapping_windows";

/**
 * Validates one menu's weekly windows: sane days and times, no zero-length windows, and no two windows of the SAME
 * menu overlapping (overnight windows included, Saturday night wrapping into Sunday). Different menus may overlap.
 */
export function validateMenuWindows(windows: readonly ScheduleWindow[]): WindowProblem | null {
  if (windows.length > MAX_WINDOWS_PER_MENU) return "too_many_windows";
  const spans: [number, number][] = [];
  for (const w of windows) {
    if (!Number.isInteger(w.dayOfWeek) || w.dayOfWeek < 0 || w.dayOfWeek > 6)
      return "invalid_weekday";
    let start: number;
    let end: number;
    try {
      start = minutesOfDay(w.startTime);
      end = minutesOfDay(w.endTime);
    } catch {
      return "invalid_time";
    }
    if (start >= DAY) return "invalid_time"; // a window cannot start at 24:00
    // Equal times would be ambiguous (empty or 24 h): a whole day is written 00:00–24:00.
    if (start === end) return "empty_window";
    const [s, e] = span(w);
    const offset = w.dayOfWeek * DAY;
    spans.push([offset + s, offset + e]);
  }
  for (let i = 0; i < spans.length; i++) {
    for (let j = i + 1; j < spans.length; j++) {
      const a = spans[i];
      const b = spans[j];
      if (a && b && overlapsOnWeek(a, b)) return "overlapping_windows";
    }
  }
  return null;
}

/** Interval overlap on the weekly circle (a Saturday overnight window continues into Sunday morning). */
function overlapsOnWeek(a: [number, number], b: [number, number]): boolean {
  for (const shift of [-WEEK, 0, WEEK]) {
    if (a[0] < b[1] + shift && b[0] + shift < a[1]) return true;
  }
  return false;
}
