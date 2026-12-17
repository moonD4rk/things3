import { describe, expect, it } from "vitest";
import { decodeRepeatRule, describeRepeat, repeatText, summarizeRepeat } from "./repeat.ts";
import type { RepeatOffset, RepeatRule, RepeatUnit } from "./repeat.ts";

const plistHeader = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">`;

function rulePlist(body: string): string {
  return `${plistHeader}<dict>${body}</dict></plist>`;
}

function rule(
  unit: RepeatUnit | undefined,
  every: number,
  more: Partial<RepeatRule> = {},
): RepeatRule {
  return { unit, every, afterCompletion: false, offsets: [], until: undefined, ...more };
}

const [sun, mon, , , thu, fri] = [0, 1, 2, 3, 4, 5];

describe("summarizeRepeat", () => {
  it.each<[string, RepeatRule, string]>([
    ["daily", rule("day", 1), "every day"],
    ["every few days", rule("day", 3), "every 3 days"],
    [
      "after completion has no anchor",
      rule("month", 11, { afterCompletion: true, offsets: [{ day: 0 }] }),
      "every 11 months after completion",
    ],
    ["weekly on one day", rule("week", 1, { offsets: [{ weekday: fri }] }), "every week on Fri"],
    [
      "weekly on several days",
      rule("week", 2, { offsets: [{ weekday: mon }, { weekday: thu }] }),
      "every 2 weeks on Mon, Thu",
    ],
    [
      "monthly days are stored zero-based",
      rule("month", 1, { offsets: [{ day: 1 }] }),
      "every month on the 2nd",
    ],
    [
      "monthly on the last day",
      rule("month", 3, { offsets: [{ day: -1 }] }),
      "every 3 months on the last day",
    ],
    [
      "monthly on a weekday",
      rule("month", 1, { offsets: [{ weekday: mon, ordinal: 1 }] }),
      "every month on the 1st Mon",
    ],
    [
      "monthly on the last weekday",
      rule("month", 1, { offsets: [{ weekday: fri, ordinal: -1 }] }),
      "every month on the last Fri",
    ],
    [
      "yearly months are stored zero-based",
      rule("year", 1, { offsets: [{ month: 2, day: 13 }] }),
      "every year on Mar 14",
    ],
    [
      "an end date",
      rule("week", 1, { until: "2027-01-31", offsets: [{ weekday: sun }] }),
      "every week on Sun, until 2027-01-31",
    ],
    ["an unknown unit still says it repeats", rule(undefined, 1), "repeats"],
  ])("%s", (_name, given, summary) => {
    expect(summarizeRepeat(given)).toBe(summary);
  });

  it.each([
    [1, "1st"],
    [2, "2nd"],
    [3, "3rd"],
    [4, "4th"],
    [11, "11th"],
    [12, "12th"],
    [13, "13th"],
    [21, "21st"],
    [22, "22nd"],
    [23, "23rd"],
    [30, "30th"],
    [31, "31st"],
  ])("names day %i of the month as the %s", (day, name) => {
    const offsets: RepeatOffset[] = [{ day: day - 1 }];
    expect(summarizeRepeat(rule("month", 1, { offsets }))).toBe(`every month on the ${name}`);
  });
});

describe("repeatText", () => {
  const weekly = rule("week", 1, { afterCompletion: true });

  it("marks a series with no next occurrence that is not paused as ended", () => {
    const repeat = describeRepeat(weekly, false, true, false);
    expect(repeat.ended).toBe(true);
    expect(repeatText(repeat)).toBe("every week after completion (ended)");
  });

  it("marks a paused series as paused, never as ended", () => {
    const repeat = describeRepeat(weekly, true, true, false);
    expect(repeat.ended).toBe(false);
    expect(repeatText(repeat)).toBe("every week after completion (paused)");
  });

  it("leaves a series with a next occurrence, and every copy of it, unmarked", () => {
    expect(repeatText(describeRepeat(weekly, false, true, true))).toBe(
      "every week after completion",
    );
    expect(repeatText(describeRepeat(weekly, false, false, false))).toBe(
      "every week after completion",
    );
  });
});

describe("decodeRepeatRule", () => {
  it("reads the app's property list", () => {
    const decoded = decodeRepeatRule(
      rulePlist(`
        <key>ed</key><real>64092211200</real>
        <key>fa</key><integer>2</integer>
        <key>fu</key><integer>256</integer>
        <key>ia</key><real>1741910400</real>
        <key>of</key><array>
          <dict><key>wd</key><integer>1</integer></dict>
          <dict><key>wd</key><integer>5</integer></dict>
        </array>
        <key>rc</key><integer>0</integer>
        <key>tp</key><integer>0</integer>`),
    );
    expect(decoded).toEqual(rule("week", 2, { offsets: [{ weekday: mon }, { weekday: fri }] }));
  });

  it("reads the replica's JSON the same way", () => {
    const json = '{"ed":64092211200,"fa":2,"fu":256,"of":[{"wd":1},{"wd":5}],"tp":0}';
    expect(decodeRepeatRule(json)).toEqual(
      rule("week", 2, { offsets: [{ weekday: mon }, { weekday: fri }] }),
    );
  });

  it("reads an end date, after completion", () => {
    const decoded = decodeRepeatRule(
      rulePlist(`
        <key>ed</key><real>1712016000</real>
        <key>fa</key><integer>11</integer>
        <key>fu</key><integer>8</integer>
        <key>of</key><array><dict><key>dy</key><integer>-1</integer></dict></array>
        <key>tp</key><integer>1</integer>`),
    );
    expect(decoded).toEqual(
      rule("month", 11, { afterCompletion: true, until: "2024-04-02", offsets: [{ day: -1 }] }),
    );
  });

  it("reads months, days, and weekday ordinals", () => {
    const decoded = decodeRepeatRule(
      rulePlist(`
        <key>fa</key><integer>1</integer>
        <key>fu</key><integer>4</integer>
        <key>of</key><array>
          <dict><key>dy</key><integer>13</integer><key>mo</key><integer>2</integer></dict>
          <dict><key>wd</key><integer>0</integer><key>wdo</key><integer>2</integer></dict>
        </array>`),
    );
    expect(decoded?.offsets).toEqual([
      { day: 13, month: 2 },
      { weekday: sun, ordinal: 2 },
    ]);
  });

  it("counts a missing interval as one", () => {
    expect(decodeRepeatRule(rulePlist("<key>fu</key><integer>16</integer>"))).toEqual(
      rule("day", 1),
    );
  });

  it.each([
    ["empty", ""],
    ["binary", new Uint8Array([0x00, 0xff, 0x10])],
    ["truncated", `${plistHeader}<dict><key>fu</key><integer>16`],
    ["not a dictionary", `${plistHeader}<array><integer>1</integer></array></plist>`],
    ["a non-numeric unit", rulePlist("<key>fu</key><integer>weekly</integer>")],
    ["no rule", null],
  ])("refuses %s", (_name, stored) => {
    expect(decodeRepeatRule(stored)).toBeUndefined();
  });
});
