import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  addDays,
  Calendar,
  formatDay,
  packCalendarDay,
  parseDay,
  unpackCalendarDay,
  unpackClockTime,
} from "./calendar.ts";

describe("calendar days", () => {
  it("packs and unpacks every day the app can store", () => {
    fc.assert(
      fc.property(
        fc.date({
          min: new Date("0002-01-01T00:00:00Z"),
          max: new Date("4000-12-31T00:00:00Z"),
          noInvalidDate: true,
        }),
        (date) => {
          const day = formatDay(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate());
          expect(unpackCalendarDay(packCalendarDay(day))).toBe(day);
        },
      ),
    );
  });

  it("packs a day as year<<16 | month<<12 | day<<7", () => {
    expect(packCalendarDay("2028-01-01")).toBe(132911232);
  });

  it("reads no day from the unset and the decided-per-occurrence sentinels", () => {
    expect(unpackCalendarDay(packCalendarDay("0001-01-01"))).toBeUndefined();
    expect(unpackCalendarDay(packCalendarDay("4001-01-01"))).toBeUndefined();
    expect(unpackCalendarDay(0)).toBeUndefined();
  });

  it("unpacks a reminder time packed as hour<<26 | minute<<20", () => {
    expect(unpackClockTime((9 << 26) | (30 << 20))).toBe("09:30");
  });

  it.each([
    ["2024-02-29", "2024-02-29"],
    ["2025-02-29", undefined],
    ["2025-13-01", undefined],
    ["2025-2-1", undefined],
    ["tomorrow", undefined],
  ])("parses %s as %s", (text, day) => {
    expect(parseDay(text)).toBe(day);
  });

  it("adds days across months, leap days, and years", () => {
    expect(addDays("2024-02-28", 1)).toBe("2024-02-29");
    expect(addDays("2024-03-01", -1)).toBe("2024-02-29");
    expect(addDays("2025-12-31", 1)).toBe("2026-01-01");
  });

  it("stops at the first and last days a CalendarDay holds, however far it is asked to go", () => {
    expect(addDays("2025-04-01", 99_999_999)).toBe("9999-12-31");
    expect(addDays("2025-04-01", -200_000_000)).toBe("0001-01-01");
    expect(addDays("9999-12-30", 1)).toBe("9999-12-31");
    expect(addDays("9999-12-31", 1)).toBe("9999-12-31");
  });
});

describe("Calendar", () => {
  const newYork = new Calendar("America/New_York");

  it("starts a day at local midnight, on either side of a daylight saving change", () => {
    expect(newYork.startOf("2025-03-09")).toBe(Date.parse("2025-03-09T05:00:00Z") / 1000);
    expect(newYork.startOf("2025-03-10")).toBe(Date.parse("2025-03-10T04:00:00Z") / 1000);
    expect(newYork.startOf("2025-11-02")).toBe(Date.parse("2025-11-02T04:00:00Z") / 1000);
    expect(newYork.startOf("2025-11-03")).toBe(Date.parse("2025-11-03T05:00:00Z") / 1000);
  });

  it("starts a day whose midnight is skipped at the first instant that exists", () => {
    const santiago = new Calendar("America/Santiago");
    const start = santiago.startOf("2024-09-08");
    expect(start).toBe(Date.parse("2024-09-08T04:00:00Z") / 1000);
    expect(santiago.dayOf(start)).toBe("2024-09-08");
    expect(santiago.dayOf(start - 1)).toBe("2024-09-07");
  });

  it("names the day of an instant in its zone", () => {
    const instant = Date.parse("2025-04-01T03:30:00Z") / 1000;
    expect(newYork.dayOf(instant)).toBe("2025-03-31");
    expect(new Calendar("UTC").dayOf(instant)).toBe("2025-04-01");
  });

  it("formats an instant with the zone's offset, or Z in UTC", () => {
    const instant = Date.parse("2025-04-01T16:00:00.750Z") / 1000;
    expect(newYork.formatInstant(instant)).toBe("2025-04-01T12:00:00-04:00");
    expect(new Calendar("UTC").formatInstant(instant)).toBe("2025-04-01T16:00:00Z");
  });

  it("shows a corrupt instant beyond what a Date holds at the limit instead of failing", () => {
    expect(newYork.dayOf(1e13)).toMatch(/^275760-09-\d{2}$/u);
    expect(newYork.formatInstant(-1e13)).toBe("0001-01-01T19:03:58-04:56");
    expect(newYork.dayOf(Number.NaN)).toBe("1969-12-31");
    expect(new Calendar("UTC").startOf("0001-01-02")).toBe(-62_135_510_400);
  });

  it.each(["", "Not/AZone"])("refuses the zone %j", (zone) => {
    expect(() => new Calendar(zone)).toThrow(RangeError);
  });
});
