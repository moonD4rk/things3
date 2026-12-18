import { isRecord } from "../json.ts";
import { parsePlist } from "../replica/plist.ts";
import type { SqlValue } from "../sql.ts";
import { formatDay } from "./calendar.ts";
import type { CalendarDay } from "./calendar.ts";

/** RepeatUnit is the calendar unit a series counts in. */
export type RepeatUnit = "day" | "week" | "month" | "year";

/** RepeatOffset pins an occurrence within its period; day and month are zero-based, and day -1 is the last. */
export interface RepeatOffset {
  readonly day?: number;
  readonly weekday?: number;
  readonly month?: number;
  readonly ordinal?: number;
}

/** RepeatRule is a decoded rule: the app's property list locally, the same keys as JSON in the replica. */
export interface RepeatRule {
  readonly unit: RepeatUnit | undefined;
  readonly every: number;
  /** afterCompletion counts the interval from the day the previous occurrence was completed. */
  readonly afterCompletion: boolean;
  readonly offsets: readonly RepeatOffset[];
  /** until is the last day of the series, undefined when it never ends. */
  readonly until: CalendarDay | undefined;
}

/** Repeat is how an item's series recurs, as the tools report it. */
export interface Repeat {
  readonly rule: RepeatRule;
  readonly paused: boolean;
  /** ended marks a series that will create no more occurrences without being paused. */
  readonly ended: boolean;
  readonly summary: string;
}

const units: Readonly<Record<number, RepeatUnit>> = {
  4: "year",
  8: "month",
  16: "day",
  256: "week",
};
const neverEnds = Date.UTC(4001, 0, 1) / 1000;
const weekdays = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const decoder = new TextDecoder();

/** decodeRepeatRule reads a stored rule, XML from the app or JSON from the replica, or returns undefined. */
export function decodeRepeatRule(stored: SqlValue): RepeatRule | undefined {
  if (stored === null || typeof stored === "number") return undefined;
  const text = (typeof stored === "string" ? stored : decoder.decode(stored)).trim();
  const parsed = text.startsWith("<") ? parsePlist(text) : parseJson(text);
  return isRecord(parsed) ? ruleOf(parsed) : undefined;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function ruleOf(dict: Record<string, unknown>): RepeatRule {
  const ends = dict["ed"];
  let until: CalendarDay | undefined;
  if (typeof ends === "number" && ends < neverEnds) {
    const day = new Date(Math.trunc(ends) * 1000);
    until = formatDay(day.getUTCFullYear(), day.getUTCMonth() + 1, day.getUTCDate());
  }
  const offsets = Array.isArray(dict["of"]) ? dict["of"] : [];
  return {
    unit: units[int(dict["fu"])],
    every: Math.max(int(dict["fa"]), 1),
    afterCompletion: int(dict["tp"]) === 1,
    offsets: offsets.filter(isRecord).map(offsetOf),
    until,
  };
}

function offsetOf(entry: Record<string, unknown>): RepeatOffset {
  return {
    ...("dy" in entry ? { day: int(entry["dy"]) } : {}),
    ...("wd" in entry ? { weekday: int(entry["wd"]) } : {}),
    ...("mo" in entry ? { month: int(entry["mo"]) } : {}),
    ...("wdo" in entry ? { ordinal: int(entry["wdo"]) } : {}),
  };
}

function int(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? Math.trunc(value) : 0;
}

/** describeRepeat builds the reported repeat of an item; ended needs to know whether a template has a next day. */
export function describeRepeat(
  rule: RepeatRule,
  paused: boolean,
  template: boolean,
  hasNext: boolean,
): Repeat {
  return { rule, paused, ended: template && !hasNext && !paused, summary: summarizeRepeat(rule) };
}

/** repeatText renders a repeat in words, with the series' state: every 2 weeks on Mon (paused). */
export function repeatText(repeat: Repeat): string {
  if (repeat.paused) return `${repeat.summary} (paused)`;
  if (repeat.ended) return `${repeat.summary} (ended)`;
  return repeat.summary;
}

/** summarizeRepeat renders a rule in words: every week on Mon, every 2 months on the last day. */
export function summarizeRepeat(rule: RepeatRule): string {
  if (rule.unit === undefined) return "repeats";
  let summary = rule.every > 1 ? `every ${rule.every} ${rule.unit}s` : `every ${rule.unit}`;
  if (rule.afterCompletion) {
    summary += " after completion";
  } else {
    const on = rule.offsets
      .map((offset) => offsetText(rule.unit, offset))
      .filter((part) => part !== "")
      .join(", ");
    if (on !== "") summary += ` on ${on}`;
  }
  if (rule.until !== undefined) summary += `, until ${rule.until}`;
  return summary;
}

function offsetText(unit: RepeatUnit | undefined, offset: RepeatOffset): string {
  let day = "";
  if (offset.weekday !== undefined && offset.ordinal !== undefined) {
    day = `the ${ordinal(offset.ordinal)} ${weekdayName(offset.weekday)}`;
  } else if (offset.weekday !== undefined) {
    day = weekdayName(offset.weekday);
  } else if (offset.day !== undefined) {
    day = offset.day < 0 ? "the last day" : `the ${ordinal(offset.day + 1)}`;
  }
  if (unit !== "year" || offset.month === undefined) return day;
  const month = monthName(offset.month + 1);
  if (offset.weekday !== undefined || (offset.day !== undefined && offset.day < 0)) {
    return `${day} of ${month}`;
  }
  if (offset.day !== undefined) return `${month} ${offset.day + 1}`;
  return month;
}

// Out-of-range values render as the Go version did, the first three characters of its unknown-value text.
function weekdayName(weekday: number): string {
  return weekdays[weekday] ?? "%!W";
}

function monthName(month: number): string {
  return months[month - 1] ?? "%!M";
}

function ordinal(n: number): string {
  if (n < 0) return "last";
  let suffix = "th";
  if (n % 100 < 11 || n % 100 > 13) {
    if (n % 10 === 1) suffix = "st";
    else if (n % 10 === 2) suffix = "nd";
    else if (n % 10 === 3) suffix = "rd";
  }
  return `${n}${suffix}`;
}
