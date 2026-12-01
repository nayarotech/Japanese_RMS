/**
 * Menu availability rules (pure): weekday/weekend schedules, several windows per day, overnight windows, exact
 * start/end boundaries, time zones (incl. midnight and DST), operating hours, disabled menus/windows, transitions
 * and schedule validation.
 */
import { describe, expect, it } from "vitest";
import {
  type MenuDefinition,
  type ScheduleWindow,
  isMenuAvailableAt,
  resolveAvailability,
  validateMenuWindows,
} from "./availability.js";

const TOKYO = "Asia/Tokyo";
/** A Tokyo wall-clock instant. 2026-11-30 is a Monday, 12-04 Friday, 12-05 Saturday, 12-06 Sunday. */
const jst = (local: string) => new Date(`${local}:00+09:00`);
const w = (dayOfWeek: number, startTime: string, endTime: string, isActive = true) =>
  ({ dayOfWeek, startTime, endTime, isActive }) satisfies ScheduleWindow;
const scheduled = (id: string, windows: ScheduleWindow[], isActive = true): MenuDefinition => ({
  id,
  isActive,
  availabilityMode: "scheduled",
  windows,
});
const WEEKDAYS = [1, 2, 3, 4, 5];
const lunch = scheduled(
  "lunch",
  WEEKDAYS.map((d) => w(d, "11:00", "15:00")),
);
const dinner = scheduled(
  "dinner",
  [0, 1, 2, 3, 4, 5, 6].map((d) => w(d, "17:00", "22:00")),
);
const allDay: MenuDefinition = {
  id: "all",
  isActive: true,
  availabilityMode: "operating_hours",
  windows: [],
};
const at = (
  m: MenuDefinition,
  local: string,
  hours: Parameters<typeof isMenuAvailableAt>[3] = null,
) => isMenuAvailableAt(m, jst(local), TOKYO, hours);

describe("weekly schedules", () => {
  it("weekday-only lunch: Monday–Friday 11:00–15:00, not on the weekend", () => {
    expect(at(lunch, "2026-11-30T12:30")).toBe(true); // Monday
    expect(at(lunch, "2026-12-04T12:30")).toBe(true); // Friday
    expect(at(lunch, "2026-12-05T12:30")).toBe(false); // Saturday
    expect(at(lunch, "2026-12-06T12:30")).toBe(false); // Sunday
    expect(at(lunch, "2026-11-30T19:00")).toBe(false);
  });

  it("weekend-only menu is unavailable on weekdays", () => {
    const weekend = scheduled("weekend", [w(6, "10:00", "16:00"), w(0, "10:00", "16:00")]);
    expect(at(weekend, "2026-12-05T10:00")).toBe(true);
    expect(at(weekend, "2026-12-06T15:59")).toBe(true);
    expect(at(weekend, "2026-12-04T12:00")).toBe(false);
    expect(at(weekend, "2026-11-30T12:00")).toBe(false);
  });

  it("multiple windows on one day (Saturday 11:00–14:00 and 14:30–16:00)", () => {
    const sat = scheduled("sat", [w(6, "11:00", "14:00"), w(6, "14:30", "16:00")]);
    expect(at(sat, "2026-12-05T13:59")).toBe(true);
    expect(at(sat, "2026-12-05T14:00")).toBe(false);
    expect(at(sat, "2026-12-05T14:15")).toBe(false);
    expect(at(sat, "2026-12-05T14:30")).toBe(true);
    expect(at(sat, "2026-12-05T16:00")).toBe(false);
  });

  it("start is inclusive and end is exclusive (exact boundaries)", () => {
    expect(at(lunch, "2026-11-30T10:59")).toBe(false);
    expect(at(lunch, "2026-11-30T11:00")).toBe(true);
    expect(at(lunch, "2026-11-30T14:59")).toBe(true);
    expect(at(lunch, "2026-11-30T15:00")).toBe(false);
    // One millisecond before the end is still inside.
    expect(
      isMenuAvailableAt(lunch, new Date(jst("2026-11-30T15:00").getTime() - 1), TOKYO, null),
    ).toBe(true);
  });

  it("overnight window Friday 18:00–02:00 runs into Saturday morning only", () => {
    const late = scheduled("late", [w(5, "18:00", "02:00")]);
    expect(at(late, "2026-12-04T17:59")).toBe(false);
    expect(at(late, "2026-12-04T18:00")).toBe(true);
    expect(at(late, "2026-12-04T23:59")).toBe(true);
    expect(at(late, "2026-12-05T00:00")).toBe(true); // Saturday after midnight
    expect(at(late, "2026-12-05T01:59")).toBe(true);
    expect(at(late, "2026-12-05T02:00")).toBe(false);
    // Thursday night is not covered (the window belongs to Friday).
    expect(at(late, "2026-12-04T01:00")).toBe(false);
    expect(at(late, "2026-12-05T18:30")).toBe(false);
  });

  it("Saturday overnight wraps into Sunday; 24:00 ends exactly at midnight", () => {
    const sat = scheduled("sat", [w(6, "20:00", "03:00")]);
    expect(at(sat, "2026-12-06T02:59")).toBe(true); // Sunday early morning
    expect(at(sat, "2026-12-06T03:00")).toBe(false);
    const toMidnight = scheduled("m", [w(1, "20:00", "24:00")]);
    expect(at(toMidnight, "2026-11-30T23:59")).toBe(true);
    expect(at(toMidnight, "2026-12-01T00:00")).toBe(false);
  });

  it("disabled menus and disabled windows never apply", () => {
    expect(at({ ...lunch, isActive: false }, "2026-11-30T12:00")).toBe(false);
    const paused = scheduled("p", [w(1, "11:00", "15:00", false)]);
    expect(at(paused, "2026-11-30T12:00")).toBe(false);
    expect(at({ ...allDay, isActive: false }, "2026-11-30T12:00")).toBe(false);
  });
});

describe("time zones", () => {
  it("evaluates on the branch's clock, not UTC", () => {
    // 02:30 UTC Monday = 11:30 Tokyo Monday: lunch is open in Tokyo.
    const instant = new Date("2026-11-30T02:30:00Z");
    expect(isMenuAvailableAt(lunch, instant, TOKYO, null)).toBe(true);
    expect(isMenuAvailableAt(lunch, instant, "UTC", null)).toBe(false);
  });

  it("handles the Tokyo midnight boundary while UTC is still on the previous day", () => {
    // 15:00 UTC Sunday = 00:00 Tokyo Monday.
    const midnight = new Date("2026-11-29T15:00:00Z");
    const mondayEarly = scheduled("early", [w(1, "00:00", "06:00")]);
    const sundayNight = scheduled("night", [w(0, "18:00", "24:00")]);
    expect(isMenuAvailableAt(mondayEarly, midnight, TOKYO, null)).toBe(true);
    expect(isMenuAvailableAt(sundayNight, midnight, TOKYO, null)).toBe(false);
    expect(isMenuAvailableAt(sundayNight, new Date(midnight.getTime() - 60_000), TOKYO, null)).toBe(
      true,
    );
  });

  it("keeps wall-clock semantics across a DST change (America/New_York, 2026-03-08)", () => {
    const sunday = scheduled("brunch", [w(0, "11:00", "15:00")]);
    // 11:30 EDT (UTC-4) on the day clocks moved forward.
    expect(
      isMenuAvailableAt(sunday, new Date("2026-03-08T15:30:00Z"), "America/New_York", null),
    ).toBe(true);
    // 10:30 EDT is before the window.
    expect(
      isMenuAvailableAt(sunday, new Date("2026-03-08T14:30:00Z"), "America/New_York", null),
    ).toBe(false);
  });
});

describe("operating hours (all-day menus)", () => {
  const hours = [1, 2, 3, 4, 5, 6, 0].map((weekday) => ({
    weekday,
    opensAt: "11:00",
    closesAt: "22:00",
  }));

  it("follows the channel's operating hours: closed means not orderable", () => {
    expect(at(allDay, "2026-11-30T11:00", hours)).toBe(true);
    expect(at(allDay, "2026-11-30T21:59", hours)).toBe(true);
    expect(at(allDay, "2026-11-30T22:00", hours)).toBe(false);
    expect(at(allDay, "2026-11-30T03:00", hours)).toBe(false);
    expect(at(allDay, "2026-11-30T03:00", [])).toBe(false); // no hours configured = closed
  });

  it("dine-in has no configured hours: the all-day menu follows the dining session", () => {
    expect(at(allDay, "2026-11-30T03:00", null)).toBe(true);
  });
});

describe("resolveAvailability", () => {
  const menus = [lunch, dinner, allDay];

  it("12:30 on a weekday: Lunch + All-Day; 19:00: Dinner + All-Day", () => {
    const noon = resolveAvailability(menus, jst("2026-11-30T12:30"), TOKYO, null);
    expect(noon.menus.filter((m) => m.isAvailable).map((m) => m.menuId)).toEqual(["lunch", "all"]);
    const evening = resolveAvailability(menus, jst("2026-11-30T19:00"), TOKYO, null);
    expect(evening.menus.filter((m) => m.isAvailable).map((m) => m.menuId)).toEqual([
      "dinner",
      "all",
    ]);
  });

  it("reports when each menu ends or starts and the next transition", () => {
    const r = resolveAvailability(menus, jst("2026-11-30T14:55"), TOKYO, null);
    const lunchState = r.menus.find((m) => m.menuId === "lunch");
    const dinnerState = r.menus.find((m) => m.menuId === "dinner");
    expect(lunchState?.availableUntil).toEqual(jst("2026-11-30T15:00"));
    expect(dinnerState?.nextAvailableAt).toEqual(jst("2026-11-30T17:00"));
    expect(r.nextChangeAt).toEqual(jst("2026-11-30T15:00"));
    // Friday after lunch: lunch next starts on Monday.
    const fri = resolveAvailability(menus, jst("2026-12-04T16:00"), TOKYO, null);
    expect(fri.menus.find((m) => m.menuId === "lunch")?.nextAvailableAt).toEqual(
      jst("2026-12-07T11:00"),
    );
  });

  it("adjacent windows of one menu are not reported as a transition", () => {
    const split = scheduled("split", [w(1, "11:00", "14:00"), w(1, "14:00", "16:00")]);
    const r = resolveAvailability([split], jst("2026-11-30T12:00"), TOKYO, null);
    expect(r.menus[0]?.availableUntil).toEqual(jst("2026-11-30T16:00"));
    expect(r.nextChangeAt).toEqual(jst("2026-11-30T16:00"));
  });

  it("an overnight window ends on the next local day", () => {
    const late = scheduled("late", [w(5, "18:00", "02:00")]);
    const r = resolveAvailability([late], jst("2026-12-04T23:00"), TOKYO, null);
    expect(r.menus[0]?.availableUntil).toEqual(jst("2026-12-05T02:00"));
  });

  it("no transition at all when nothing is scheduled", () => {
    const r = resolveAvailability([allDay], jst("2026-11-30T12:00"), TOKYO, null);
    expect(r.nextChangeAt).toBeNull();
    expect(r.menus[0]).toMatchObject({ isAvailable: true, availableUntil: null });
  });
});

describe("validateMenuWindows", () => {
  it("accepts typical lunch, multi-window and overnight schedules", () => {
    expect(validateMenuWindows(lunch.windows)).toBeNull();
    expect(validateMenuWindows([w(6, "11:00", "14:00"), w(6, "14:30", "16:00")])).toBeNull();
    expect(validateMenuWindows([w(5, "18:00", "02:00"), w(6, "11:00", "14:00")])).toBeNull();
    expect(validateMenuWindows([w(1, "00:00", "24:00")])).toBeNull();
    expect(validateMenuWindows([w(1, "11:00", "14:00"), w(1, "14:00", "16:00")])).toBeNull();
  });

  it("rejects overlaps, including an overnight window running into the next day's window", () => {
    expect(validateMenuWindows([w(1, "11:00", "15:00"), w(1, "14:00", "16:00")])).toBe(
      "overlapping_windows",
    );
    expect(validateMenuWindows([w(5, "18:00", "02:00"), w(6, "01:00", "03:00")])).toBe(
      "overlapping_windows",
    );
    // Saturday night into Sunday morning wraps around the week.
    expect(validateMenuWindows([w(6, "20:00", "03:00"), w(0, "02:00", "05:00")])).toBe(
      "overlapping_windows",
    );
  });

  it("rejects empty windows, invalid times and invalid days", () => {
    expect(validateMenuWindows([w(1, "11:00", "11:00")])).toBe("empty_window");
    expect(validateMenuWindows([w(1, "24:00", "02:00")])).toBe("invalid_time");
    expect(validateMenuWindows([w(1, "25:00", "26:00")])).toBe("invalid_time");
    expect(validateMenuWindows([w(7, "11:00", "12:00")])).toBe("invalid_weekday");
  });
});
