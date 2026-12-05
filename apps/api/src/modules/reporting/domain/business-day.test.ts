import { describe, expect, it } from "vitest";
import {
  businessDateOf,
  businessDayWindow,
  cutoffMinutesOf,
  parseBusinessDate,
  shiftBusinessDate,
} from "./business-day.js";

const tokyo = { timeZone: "Asia/Tokyo", cutoffMinutes: 4 * 60 };
const at = (iso: string) => new Date(iso);

describe("business date (Asia/Tokyo, 04:00 cutoff)", () => {
  it("attributes after-midnight sales to the previous business date", () => {
    expect(businessDateOf(at("2026-12-05T23:59:00+09:00"), tokyo)).toBe("2026-12-05");
    expect(businessDateOf(at("2026-12-06T00:00:00+09:00"), tokyo)).toBe("2026-12-05");
    expect(businessDateOf(at("2026-12-06T01:30:00+09:00"), tokyo)).toBe("2026-12-05");
    expect(businessDateOf(at("2026-12-06T03:59:59.999+09:00"), tokyo)).toBe("2026-12-05");
  });

  it("starts the new business date exactly at the cutoff", () => {
    expect(businessDateOf(at("2026-12-06T04:00:00+09:00"), tokyo)).toBe("2026-12-06");
    expect(businessDateOf(at("2026-12-06T04:00:00.001+09:00"), tokyo)).toBe("2026-12-06");
  });

  it("gives a 24-hour half-open window from cutoff to cutoff", () => {
    const w = businessDayWindow("2026-12-05", tokyo);
    expect(w.start.toISOString()).toBe("2026-12-04T19:00:00.000Z"); // 04:00 JST
    expect(w.end.toISOString()).toBe("2026-12-05T19:00:00.000Z");
  });

  it("handles month and year ends", () => {
    expect(businessDateOf(at("2027-01-01T02:00:00+09:00"), tokyo)).toBe("2026-12-31");
    expect(businessDayWindow("2026-12-31", tokyo).end.toISOString()).toBe(
      "2026-12-31T19:00:00.000Z",
    );
    expect(businessDateOf(at("2028-03-01T03:00:00+09:00"), tokyo)).toBe("2028-02-29");
  });

  it("supports a midnight cutoff (calendar days)", () => {
    const midnight = { timeZone: "Asia/Tokyo", cutoffMinutes: 0 };
    expect(businessDateOf(at("2026-12-06T00:00:00+09:00"), midnight)).toBe("2026-12-06");
    expect(businessDateOf(at("2026-12-05T23:59:59+09:00"), midnight)).toBe("2026-12-05");
  });
});

describe("branch time zones", () => {
  it("Asia/Kathmandu (+05:45) uses its own wall clock", () => {
    const ktm = { timeZone: "Asia/Kathmandu", cutoffMinutes: 4 * 60 };
    const w = businessDayWindow("2026-12-05", ktm);
    expect(w.start.toISOString()).toBe("2026-12-04T22:15:00.000Z");
    // The same instant is a different business date in Tokyo and in Kathmandu.
    const instant = at("2026-12-04T20:00:00Z"); // 05:00 JST on the 5th, 01:45 NPT on the 5th
    expect(businessDateOf(instant, tokyo)).toBe("2026-12-05");
    expect(businessDateOf(instant, ktm)).toBe("2026-12-04");
  });

  it("America/New_York: 23-hour and 25-hour days around daylight-saving changes", () => {
    const ny = { timeZone: "America/New_York", cutoffMinutes: 4 * 60 };
    const spring = businessDayWindow("2026-03-08", ny); // clocks jump 02:00 -> 03:00
    expect((spring.end.getTime() - spring.start.getTime()) / 3_600_000).toBe(24);
    const springBefore = businessDayWindow("2026-03-07", ny);
    expect((springBefore.end.getTime() - springBefore.start.getTime()) / 3_600_000).toBe(23);
    const fall = businessDayWindow("2026-10-31", ny); // 2026-11-01 02:00 -> 01:00 inside this window
    expect((fall.end.getTime() - fall.start.getTime()) / 3_600_000).toBe(25);
  });

  it("every instant lies in the window of its business date, and windows tile without gaps", () => {
    for (const rules of [
      tokyo,
      { timeZone: "Asia/Kathmandu", cutoffMinutes: 4 * 60 },
      { timeZone: "America/New_York", cutoffMinutes: 4 * 60 },
      // A cutoff inside the skipped/repeated hour is still consistent.
      { timeZone: "America/New_York", cutoffMinutes: 2 * 60 + 30 },
      { timeZone: "America/New_York", cutoffMinutes: 1 * 60 + 30 },
    ]) {
      for (const startIso of ["2026-03-06T00:00:00Z", "2026-10-30T00:00:00Z"]) {
        const from = new Date(startIso).getTime();
        for (let t = from; t < from + 4 * 86_400_000; t += 7 * 60_000) {
          const instant = new Date(t);
          const date = businessDateOf(instant, rules);
          const w = businessDayWindow(date, rules);
          expect(instant >= w.start && instant < w.end).toBe(true);
          expect(businessDayWindow(shiftBusinessDate(date, 1), rules).start).toEqual(w.end);
        }
      }
    }
  });
});

describe("parsing", () => {
  it("accepts real dates only", () => {
    expect(parseBusinessDate("2026-12-05")).toEqual({ year: 2026, month: 12, day: 5 });
    expect(parseBusinessDate("2026-02-30")).toBeNull();
    expect(parseBusinessDate("2026-12-5")).toBeNull();
    expect(parseBusinessDate("20261205")).toBeNull();
  });

  it("reads PostgreSQL time values as the cutoff", () => {
    expect(cutoffMinutesOf("04:00:00")).toBe(240);
    expect(cutoffMinutesOf("00:00")).toBe(0);
    expect(() => cutoffMinutesOf("24:00")).toThrow(RangeError);
  });

  it("shifts dates across month ends", () => {
    expect(shiftBusinessDate("2026-12-31", 1)).toBe("2027-01-01");
    expect(shiftBusinessDate("2026-03-01", -1)).toBe("2026-02-28");
  });
});
