import { describe, expect, it } from "vitest";
import {
  type SpecialDay,
  type WeeklyPeriod,
  operatingStatusAt,
  validateSpecialDay,
  validateWeekly,
} from "./operating-hours.js";

const TZ = "Asia/Tokyo";
// Monday: lunch + dinner; Tuesday closed; Friday 17:00–01:00 (into Saturday).
const WEEK: WeeklyPeriod[] = [
  { dayOfWeek: 1, startTime: "11:00", endTime: "14:30" },
  { dayOfWeek: 1, startTime: "17:00", endTime: "22:00" },
  { dayOfWeek: 5, startTime: "17:00", endTime: "01:00" },
];
const none = new Map<string, SpecialDay>();
/** 2026-12-07 is a Monday. JST = UTC+9. */
const jst = (date: string, time: string) => new Date(`${date}T${time}:00+09:00`);

describe("weekly hours", () => {
  it.each([
    ["Monday lunch", "2026-12-07", "11:00", true],
    ["Monday lunch end (exclusive)", "2026-12-07", "14:30", false],
    ["Monday afternoon break", "2026-12-07", "15:00", false],
    ["Monday dinner", "2026-12-07", "21:59", true],
    ["Tuesday (closed day)", "2026-12-08", "12:00", false],
    ["Friday night", "2026-12-11", "23:30", true],
    ["Saturday 00:30 (Friday's overnight period)", "2026-12-12", "00:30", true],
    ["Saturday 01:00 (end, exclusive)", "2026-12-12", "01:00", false],
  ])("%s", (_label, date, time, open) => {
    expect(operatingStatusAt(WEEK, none, jst(date, time), TZ).open).toBe(open);
  });

  it("reports today's schedule: a day without periods is closed", () => {
    const tue = operatingStatusAt(WEEK, none, jst("2026-12-08", "12:00"), TZ).today;
    expect(tue).toEqual({ date: "2026-12-08", source: "weekly", closed: true, periods: [] });
    const mon = operatingStatusAt(WEEK, none, jst("2026-12-07", "09:00"), TZ).today;
    expect(mon.periods.map((p) => p.startTime)).toEqual(["11:00", "17:00"]);
  });

  it("rejects overlapping periods, including an overnight period running into the next day", () => {
    expect(validateWeekly(WEEK)).toBeNull();
    expect(
      validateWeekly([
        { dayOfWeek: 1, startTime: "11:00", endTime: "15:00" },
        { dayOfWeek: 1, startTime: "14:00", endTime: "22:00" },
      ]),
    ).toBe("overlapping_windows");
    expect(
      validateWeekly([
        { dayOfWeek: 5, startTime: "17:00", endTime: "01:00" },
        { dayOfWeek: 6, startTime: "00:30", endTime: "02:00" },
      ]),
    ).toBe("overlapping_windows");
    // Saturday night into Sunday morning wraps around the week.
    expect(
      validateWeekly([
        { dayOfWeek: 6, startTime: "22:00", endTime: "02:00" },
        { dayOfWeek: 0, startTime: "01:00", endTime: "03:00" },
      ]),
    ).toBe("overlapping_windows");
  });

  it("rejects empty periods and too many periods a day; allows a 24-hour day", () => {
    expect(validateWeekly([{ dayOfWeek: 2, startTime: "10:00", endTime: "10:00" }])).toBe(
      "empty_window",
    );
    expect(
      validateWeekly(
        Array.from({ length: 7 }, (_, i) => ({
          dayOfWeek: 3,
          startTime: `${String(i * 2 + 6).padStart(2, "0")}:00`,
          endTime: `${String(i * 2 + 7).padStart(2, "0")}:00`,
        })),
      ),
    ).toBe("too_many_periods");
    expect(validateWeekly([{ dayOfWeek: 3, startTime: "00:00", endTime: "24:00" }])).toBeNull();
  });
});

describe("special days", () => {
  const specials = new Map<string, SpecialDay>([
    // A Monday holiday: closed.
    ["2026-12-14", { date: "2026-12-14", closed: true, periods: [] }],
    // A normally closed Tuesday: special opening.
    [
      "2026-12-15",
      { date: "2026-12-15", closed: false, periods: [{ startTime: "12:00", endTime: "20:00" }] },
    ],
    // The Saturday after a Friday overnight: closed all day.
    ["2026-12-19", { date: "2026-12-19", closed: true, periods: [] }],
  ]);

  it("a closure replaces that date's weekly hours", () => {
    const s = operatingStatusAt(WEEK, specials, jst("2026-12-14", "12:00"), TZ);
    expect(s.open).toBe(false);
    expect(s.today).toMatchObject({ source: "special", closed: true });
    // The following Monday is back to normal.
    expect(operatingStatusAt(WEEK, specials, jst("2026-12-21", "12:00"), TZ).open).toBe(true);
  });

  it("special opening hours apply on a normally closed day", () => {
    expect(operatingStatusAt(WEEK, specials, jst("2026-12-15", "13:00"), TZ).open).toBe(true);
    expect(operatingStatusAt(WEEK, specials, jst("2026-12-15", "20:00"), TZ).open).toBe(false);
  });

  it("the previous evening's overnight period still ends normally on a closed day", () => {
    expect(operatingStatusAt(WEEK, specials, jst("2026-12-19", "00:30"), TZ).open).toBe(true);
    expect(operatingStatusAt(WEEK, specials, jst("2026-12-19", "12:00"), TZ).open).toBe(false);
  });

  it("validates closures and special hours", () => {
    expect(validateSpecialDay({ closed: true, periods: [] })).toBeNull();
    expect(
      validateSpecialDay({ closed: true, periods: [{ startTime: "10:00", endTime: "12:00" }] }),
    ).toBe("special_day_without_hours");
    expect(validateSpecialDay({ closed: false, periods: [] })).toBe("special_day_without_hours");
    expect(
      validateSpecialDay({
        closed: false,
        periods: [
          { startTime: "10:00", endTime: "14:00" },
          { startTime: "13:00", endTime: "15:00" },
        ],
      }),
    ).toBe("overlapping_windows");
  });
});

describe("time zones", () => {
  it("evaluates in the branch's own time zone", () => {
    // 12:00 JST Monday = 03:00 UTC Monday.
    const instant = new Date("2026-12-07T03:00:00Z");
    expect(operatingStatusAt(WEEK, none, instant, "Asia/Tokyo").open).toBe(true);
    // The same instant is Sunday 22:00 in New York: closed there.
    expect(operatingStatusAt(WEEK, none, instant, "America/New_York").open).toBe(false);
  });

  it("uses local wall-clock time across a daylight-saving change", () => {
    // 2026-03-08 (Sunday): New York moves from UTC-5 to UTC-4 at 02:00.
    const sunday: WeeklyPeriod[] = [{ dayOfWeek: 0, startTime: "09:00", endTime: "17:00" }];
    const at = (iso: string) => operatingStatusAt(sunday, none, new Date(iso), "America/New_York");
    expect(at("2026-03-08T12:30:00Z").open).toBe(false); // 08:30 EDT
    expect(at("2026-03-08T13:00:00Z").open).toBe(true); // 09:00 EDT
    expect(at("2026-03-08T20:59:00Z").open).toBe(true); // 16:59 EDT
    expect(at("2026-03-08T21:00:00Z").open).toBe(false); // 17:00 EDT
  });
});
