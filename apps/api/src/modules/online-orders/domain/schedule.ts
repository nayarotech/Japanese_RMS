/**
 * Ordering hours and pickup time slots, evaluated in the LOCATION's time zone. Pure functions (clock passed in).
 *
 * Rules:
 *  - Online ordering is accepted only while `now` is inside an ordering window ("open now").
 *  - Pickup slots start at each window's opening time, every `slotMinutes`, strictly before closing, and no earlier
 *    than `now + prepMinutes`. Slots for today and the next `daysAhead` days are offered.
 *  - The server regenerates the slots at submission; a requested time must be exactly one of them.
 *  - Windows never cross midnight (24:00 ends a day). No hours configured means closed (fail closed).
 */
import { localParts, minutesOfDay, zonedToUtc } from "../../../shared/time/zoned.js";

export interface HoursWindow {
  weekday: number; // 0 = Sunday
  opensAt: string; // "HH:MM" or "HH:MM:SS"
  closesAt: string; // "24:00" allowed
}

const MAX_SLOTS = 300;

// Wall-clock math is shared with menu scheduling (one implementation per platform).
export { formatMinutes, localParts, minutesOfDay, zonedToUtc } from "../../../shared/time/zoned.js";

export function isOpenAt(windows: readonly HoursWindow[], now: Date, timeZone: string): boolean {
  const local = localParts(now, timeZone);
  return windows.some(
    (w) =>
      w.weekday === local.weekday &&
      minutesOfDay(w.opensAt) <= local.minutes &&
      local.minutes < minutesOfDay(w.closesAt),
  );
}

export function pickupSlots(args: {
  windows: readonly HoursWindow[];
  now: Date;
  timeZone: string;
  prepMinutes: number;
  slotMinutes: number;
  daysAhead: number;
}): Date[] {
  const earliest = args.now.getTime() + args.prepMinutes * 60_000;
  const today = localParts(args.now, args.timeZone);
  const slots: Date[] = [];
  for (let d = 0; d <= args.daysAhead && slots.length < MAX_SLOTS; d++) {
    const date = new Date(Date.UTC(today.year, today.month - 1, today.day + d));
    const [y, m, day, weekday] = [
      date.getUTCFullYear(),
      date.getUTCMonth() + 1,
      date.getUTCDate(),
      date.getUTCDay(),
    ];
    const windows = args.windows
      .filter((w) => w.weekday === weekday)
      .sort((a, b) => minutesOfDay(a.opensAt) - minutesOfDay(b.opensAt));
    for (const w of windows) {
      const close = minutesOfDay(w.closesAt);
      for (let t = minutesOfDay(w.opensAt); t < close; t += args.slotMinutes) {
        const instant = zonedToUtc(y, m, day, t, args.timeZone);
        if (instant.getTime() >= earliest) slots.push(instant);
        if (slots.length >= MAX_SLOTS) break;
      }
    }
  }
  return slots;
}

/** Validates a weekly schedule: sane times, no overlapping windows on the same weekday. */
export function validateWindows(windows: readonly HoursWindow[]): string | null {
  for (const w of windows) {
    if (!Number.isInteger(w.weekday) || w.weekday < 0 || w.weekday > 6) return "invalid_weekday";
    let open: number;
    let close: number;
    try {
      open = minutesOfDay(w.opensAt);
      close = minutesOfDay(w.closesAt);
    } catch {
      return "invalid_time";
    }
    if (close <= open) return "closes_before_opens";
  }
  for (let d = 0; d < 7; d++) {
    const day = windows
      .filter((w) => w.weekday === d)
      .map((w) => [minutesOfDay(w.opensAt), minutesOfDay(w.closesAt)] as const)
      .sort((a, b) => a[0] - b[0]);
    for (let i = 1; i < day.length; i++) {
      const prev = day[i - 1];
      const cur = day[i];
      if (prev && cur && cur[0] < prev[1]) return "overlapping_windows";
    }
  }
  return null;
}
