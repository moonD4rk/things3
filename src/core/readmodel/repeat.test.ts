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
  it.for<{ name: string; given: RepeatRule; summary: string }>([
    { name: "daily", given: rule("day", 1), summary: "every day" },
    { name: "every few days", given: rule("day", 3), summary: "every 3 days" },
    {
      name: "after completion has no anchor",
      given: rule("month", 11, { afterCompletion: true, offsets: [{ day: 0 }] }),
      summary: "every 11 months after completion",
    },
    {
      name: "weekly on one day",
      given: rule("week", 1, { offsets: [{ weekday: fri }] }),
      summary: "every week on Fri",
    },
    {
      name: "weekly on several days",
      given: rule("week", 2, { offsets: [{ weekday: mon }, { weekday: thu }] }),
      summary: "every 2 weeks on Mon, Thu",
    },
    {
      name: "monthly days are stored zero-based",
      given: rule("month", 1, { offsets: [{ day: 1 }] }),
      summary: "every month on the 2nd",
    },
    {
      name: "monthly on the last day",
      given: rule("month", 3, { offsets: [{ day: -1 }] }),
      summary: "every 3 months on the last day",
    },
    {
      name: "monthly on a weekday",
      given: rule("month", 1, { offsets: [{ weekday: mon, ordinal: 1 }] }),
      summary: "every month on the 1st Mon",
    },
    {
      name: "monthly on the last weekday",
      given: rule("month", 1, { offsets: [{ weekday: fri, ordinal: -1 }] }),
      summary: "every month on the last Fri",
    },
    {
      name: "yearly months are stored zero-based",
      given: rule("year", 1, { offsets: [{ month: 2, day: 13 }] }),
      summary: "every year on Mar 14",
    },
    {
      name: "an end date",
      given: rule("week", 1, { until: "2027-01-31", offsets: [{ weekday: sun }] }),
      summary: "every week on Sun, until 2027-01-31",
    },
    {
      name: "an unknown unit still says it repeats",
      given: rule(undefined, 1),
      summary: "repeats",
    },
  ])("$name", ({ given, summary }) => {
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

  it.for([
    { name: "empty", stored: "" },
    { name: "binary", stored: new Uint8Array([0x00, 0xff, 0x10]) },
    { name: "truncated", stored: `${plistHeader}<dict><key>fu</key><integer>16` },
    {
      name: "not a dictionary",
      stored: `${plistHeader}<array><integer>1</integer></array></plist>`,
    },
    { name: "a non-numeric unit", stored: rulePlist("<key>fu</key><integer>weekly</integer>") },
    { name: "no rule", stored: null },
  ])("refuses $name", ({ stored }) => {
    expect(decodeRepeatRule(stored)).toBeUndefined();
  });
});
