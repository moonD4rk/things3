/** CalendarDay is a date without a time zone, written YYYY-MM-DD so that days sort as text. */
export type CalendarDay = string;

const dayPattern = /^(\d{4})-(\d{2})-(\d{2})$/u;
const secondsPerHour = 3600;
// The last instant a Date holds and the first of year 1, in seconds, each a day inside so any zone's offset fits.
const maxInstant = 8.64e12 - 86_400;
const minInstant = -62_135_596_800 + 86_400;

/** formatDay writes a year, month, and day as a CalendarDay. */
export function formatDay(year: number, month: number, day: number): CalendarDay {
  return `${pad(year, 4)}-${pad(month, 2)}-${pad(day, 2)}`;
}

/** parseDay reads a CalendarDay, or returns undefined when text is not a real date. */
export function parseDay(text: string): CalendarDay | undefined {
  const match = dayPattern.exec(text);
  if (!match) return undefined;
  const day = formatDay(Number(match[1]), Number(match[2]), Number(match[3]));
  return addDays(day, 0) === day ? day : undefined;
}

const firstDay = "0001-01-01";
const lastDay = "9999-12-31";
// More days than separate the first day from the last, so any larger step lands on a bound.
const maxStep = 3_700_000;

/** addDays moves a day by count days, either way, stopping at the first and last days a CalendarDay can hold. */
export function addDays(day: CalendarDay, count: number): CalendarDay {
  const [year, month, date] = splitDay(day);
  const moved = new Date(0);
  moved.setUTCFullYear(year, month - 1, date + Math.max(-maxStep, Math.min(maxStep, count)));
  const movedYear = moved.getUTCFullYear();
  if (movedYear < 1) return firstDay;
  if (movedYear > 9999) return lastDay;
  return formatDay(movedYear, moved.getUTCMonth() + 1, moved.getUTCDate());
}

/** splitDay returns the year, month, and day of a CalendarDay. */
export function splitDay(day: CalendarDay): [number, number, number] {
  return [Number(day.slice(0, 4)), Number(day.slice(5, 7)), Number(day.slice(8, 10))];
}

/** packCalendarDay converts a day to the Things app's packed date, `year<<16 | month<<12 | day<<7`. */
export function packCalendarDay(day: CalendarDay): number {
  const [year, month, date] = splitDay(day);
  return (year << 16) | (month << 12) | (date << 7);
}

const firstRealDay = packCalendarDay("0002-01-01");
const neverDay = packCalendarDay("4001-01-01");

/** unpackCalendarDay reads a packed date; the app's sentinels for no date and for undecided yield undefined. */
export function unpackCalendarDay(packed: number): CalendarDay | undefined {
  if (packed < firstRealDay || packed >= neverDay) return undefined;
  return formatDay(packed >> 16, (packed >> 12) & 0xf, (packed >> 7) & 0x1f);
}

/** unpackClockTime reads a packed reminder time, `hour<<26 | minute<<20`, as HH:MM. */
export function unpackClockTime(packed: number): string {
  return `${pad((packed >> 26) & 0x1f, 2)}:${pad((packed >> 20) & 0x3f, 2)}`;
}

interface WallClock {
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly hour: number;
  readonly minute: number;
  readonly second: number;
}

/** Calendar answers calendar questions in one IANA time zone: which day an instant falls on, and back. */
export class Calendar {
  /** timeZone is the canonical name of the zone. */
  readonly timeZone: string;
  readonly #format: Intl.DateTimeFormat;

  /** constructor throws a RangeError for a zone the platform does not know. */
  constructor(timeZone: string) {
    this.#format = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
    });
    this.timeZone = this.#format.resolvedOptions().timeZone;
  }

  /** dayOf returns the day an instant, in Unix seconds, falls on. */
  dayOf(seconds: number): CalendarDay {
    return this.#day(bounded(seconds));
  }

  /** startOf returns the first instant of a day, in whole Unix seconds. */
  startOf(day: CalendarDay): number {
    const [year, month, date] = splitDay(day);
    const midnight = utcSeconds(year, month, date);
    let before = midnight - 15 * secondsPerHour;
    let after = midnight + 15 * secondsPerHour;
    while (after - before > 1) {
      const middle = Math.floor((before + after) / 2);
      if (this.#day(middle) < day) before = middle;
      else after = middle;
    }
    return after;
  }

  /** formatInstant writes an instant, in Unix seconds, as RFC 3339 with the zone's offset, to the second. */
  formatInstant(seconds: number): string {
    const whole = bounded(seconds);
    const wall = this.#wall(whole);
    const offset = Math.round(
      (utcSeconds(wall.year, wall.month, wall.day, wall.hour, wall.minute, wall.second) - whole) /
        60,
    );
    const sign = offset < 0 ? "-" : "+";
    const zone =
      offset === 0
        ? "Z"
        : `${sign}${pad(Math.floor(Math.abs(offset) / 60), 2)}:${pad(Math.abs(offset) % 60, 2)}`;
    return `${formatDay(wall.year, wall.month, wall.day)}T${pad(wall.hour, 2)}:${pad(wall.minute, 2)}:${pad(wall.second, 2)}${zone}`;
  }

  #day(seconds: number): CalendarDay {
    const wall = this.#wall(seconds);
    return formatDay(wall.year, wall.month, wall.day);
  }

  #wall(seconds: number): WallClock {
    const fields: Record<string, number> = {};
    for (const part of this.#format.formatToParts(new Date(Math.floor(seconds) * 1000))) {
      if (part.type !== "literal") fields[part.type] = Number(part.value);
    }
    return {
      year: fields["year"] ?? 0,
      month: fields["month"] ?? 0,
      day: fields["day"] ?? 0,
      hour: fields["hour"] ?? 0,
      minute: fields["minute"] ?? 0,
      second: fields["second"] ?? 0,
    };
  }
}

// Date.UTC reads years 0 to 99 as 1900 to 1999; setUTCFullYear takes every year as given.
function utcSeconds(
  year: number,
  month: number,
  day: number,
  hour = 0,
  minute = 0,
  second = 0,
): number {
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  date.setUTCHours(hour, minute, second);
  return date.getTime() / 1000;
}

// A corrupt instant past what a Date holds is shown at the limit instead of failing the whole answer.
function bounded(seconds: number): number {
  if (!Number.isFinite(seconds)) return 0;
  return Math.max(minInstant, Math.min(maxInstant, Math.floor(seconds)));
}

function pad(value: number, width: number): string {
  return String(value).padStart(width, "0");
}
