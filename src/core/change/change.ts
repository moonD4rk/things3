import { addDays, parseDay } from "../readmodel/calendar.ts";
import type { CalendarDay } from "../readmodel/calendar.ts";
import {
  startAnytime,
  startSomeday,
  statusCanceled,
  statusCompleted,
  statusOpen,
} from "../readmodel/model.ts";
import type { Item } from "../readmodel/model.ts";
import { goQuote } from "../quote.ts";

/** InputError is a change that cannot be expressed: the request is wrong, not the environment. */
export class InputError extends Error {}

/** maxTitleLength is the longest title a write takes, in characters, a limit of the URL scheme. */
export const maxTitleLength = 4000;
/** maxNotesLength is the longest note a write takes, in characters, a limit of the URL scheme. */
export const maxNotesLength = 10_000;
/** maxChecklistItems is the most checklist items one write takes, a limit of the URL scheme. */
export const maxChecklistItems = 100;

/** titleTooLong is the error of a title over maxTitleLength. */
export const titleTooLong = `things3: title exceeds ${maxTitleLength} character limit`;
/** notesTooLong is the error of notes over maxNotesLength. */
export const notesTooLong = `things3: notes exceed ${maxNotesLength} character limit`;
/** tooManyChecklistItems is the error of a checklist over maxChecklistItems. */
export const tooManyChecklistItems = `things3: checklist exceeds ${maxChecklistItems} item limit`;
/** titleWithNewline is the error of a title with a line break: the app's titles are one line. */
export const titleWithNewline = "things3: title must not contain a newline";
/** checklistItemWithNewline is the error of a checklist item with a line break. */
export const checklistItemWithNewline = "things3: checklist item must not contain a newline";
/** reminderNeedsDate is the error of a reminder on an item scheduled for no particular day. */
export const reminderNeedsDate =
  "things3: reminder requires a concrete date, today, tomorrow, or evening (not someday or anytime)";
/** reminderNeedsScheduledDay is the error of an edit that sets a reminder on an item with no day. */
export const reminderNeedsScheduledDay =
  "a reminder needs a scheduled day: schedule the item first, otherwise setting the reminder would move it to today";

/** characters counts code points, as Go counted runes: not UTF-16 units or graphemes. */
export function characters(text: string): number {
  return Array.from(text).length;
}

/** TimeOfDay is a reminder's time, on the day the item is scheduled for. */
export interface TimeOfDay {
  readonly hour: number;
  readonly minute: number;
}

/** When is where a schedule puts an item: on a day, in This Evening, in Anytime, or in Someday. */
export type When =
  | { readonly kind: "day"; readonly day: CalendarDay }
  | { readonly kind: "evening" }
  | { readonly kind: "anytime" }
  | { readonly kind: "someday" };

/** Status is what complete sets: done, canceled, or open again. */
export type Status = "completed" | "canceled" | "incomplete";

/** statuses lists the values complete accepts. */
export const statuses: readonly Status[] = ["completed", "canceled", "incomplete"];

/** NewTodo is a to-do to create, with its place already resolved to identifiers. */
export interface NewTodo {
  readonly title: string;
  readonly notes?: string | undefined;
  readonly when?: When | undefined;
  readonly deadline?: CalendarDay | undefined;
  readonly reminder?: TimeOfDay | undefined;
  readonly tags?: readonly string[] | undefined;
  readonly checklist?: readonly string[] | undefined;
  /** list is the project or area the to-do goes into. */
  readonly list?: Destination | undefined;
  /** headingId is a heading of the project in list. */
  readonly headingId?: string | undefined;
}

/** NewProject is a project to create, with its area already resolved. */
export interface NewProject {
  readonly title: string;
  readonly notes?: string | undefined;
  readonly when?: When | undefined;
  readonly deadline?: CalendarDay | undefined;
  readonly reminder?: TimeOfDay | undefined;
  readonly tags?: readonly string[] | undefined;
  readonly areaId?: string | undefined;
  readonly todos?: readonly string[] | undefined;
}

/** Schedule changes when an item is scheduled, optionally with a reminder on that day. */
export interface Schedule {
  readonly when: When;
  readonly reminder?: TimeOfDay | undefined;
}

/** Destination is where a move puts an item. */
export interface Destination {
  readonly kind: "project" | "area";
  readonly uuid: string;
}

/**
 * Edit is a set of attribute changes to one to-do or project. An absent field leaves the attribute
 * alone; each clear field empties it and excludes setting the same attribute.
 */
export interface Edit {
  readonly title?: string | undefined;
  readonly notes?: string | undefined;
  readonly clearNotes?: boolean | undefined;
  readonly prependNotes?: string | undefined;
  readonly appendNotes?: string | undefined;
  readonly deadline?: CalendarDay | undefined;
  readonly clearDeadline?: boolean | undefined;
  /** reminder sets the reminder time and keeps the day the item is scheduled for. */
  readonly reminder?: TimeOfDay | undefined;
  readonly tags?: readonly string[] | undefined;
  readonly clearTags?: boolean | undefined;
  readonly addTags?: readonly string[] | undefined;
  readonly checklist?: readonly string[] | undefined;
  readonly clearChecklist?: boolean | undefined;
  readonly prependChecklist?: readonly string[] | undefined;
  readonly appendChecklist?: readonly string[] | undefined;
}

/** parseTimeOfDay reads an HH:MM reminder time as Go's time.Parse("15:04") did: one or two hour digits. */
export function parseTimeOfDay(text: string): TimeOfDay {
  const match = /^(\d{1,2}):(\d{2})$/u.exec(text);
  const hour = Number(match?.[1] ?? Number.NaN);
  const minute = Number(match?.[2] ?? Number.NaN);
  if (!(hour <= 23 && minute <= 59))
    throw new InputError(`invalid reminder ${goQuote(text)}: use HH:MM`);
  return { hour, minute };
}

/** firstWritableDay and lastWritableDay bound the days a write may set: the app reads 4001-01-01 as a sentinel. */
export const firstWritableDay = "1970-01-01";
/** lastWritableDay is the last day a write may set. */
export const lastWritableDay = "4000-12-31";

/** parseDate reads a YYYY-MM-DD date, naming the field in the error. */
export function parseDate(field: string, text: string): CalendarDay {
  const day = parseDay(text);
  if (day === undefined) throw new InputError(`invalid ${field} ${goQuote(text)}: use YYYY-MM-DD`);
  return writable(field, day);
}

function writable(field: string, day: CalendarDay): CalendarDay {
  if (day < firstWritableDay || day > lastWritableDay) {
    throw new InputError(
      `invalid ${field} ${goQuote(day)}: use a day from ${firstWritableDay} to ${lastWritableDay}`,
    );
  }
  return day;
}

/** checkWellFormed refuses text with an unpaired surrogate or a NUL, which no store reads back as sent. */
export function checkWellFormed(values: object): void {
  for (const [field, value] of Object.entries(values)) {
    const entry: unknown = value;
    const texts: readonly unknown[] = Array.isArray(entry) ? entry : [entry];
    for (const text of texts) {
      if (typeof text !== "string") continue;
      if (!text.isWellFormed() || text.includes("\u0000")) {
        throw new InputError(`things3: ${field} must be valid Unicode text without NUL characters`);
      }
    }
  }
}

/** parseWhen reads today, tomorrow, evening, anytime, someday, or a YYYY-MM-DD day. */
export function parseWhen(text: string, today: CalendarDay): When {
  if (text === "today") return { kind: "day", day: today };
  if (text === "tomorrow") return { kind: "day", day: addDays(today, 1) };
  if (text === "evening" || text === "anytime" || text === "someday") return { kind: text };
  const day = parseDay(text);
  if (day !== undefined) return { kind: "day", day: writable("when", day) };
  throw new InputError(
    `things3: unrecognized when value ${goQuote(text)} (expected today, tomorrow, evening, anytime, someday, or yyyy-mm-dd)`,
  );
}

/** touchesChecklist reports whether an edit changes the checklist, which only to-dos have. */
export function touchesChecklist(edit: Edit): boolean {
  return (
    nonEmpty(edit.checklist) ||
    edit.clearChecklist === true ||
    nonEmpty(edit.prependChecklist) ||
    nonEmpty(edit.appendChecklist)
  );
}

/** editIsEmpty reports whether an edit changes nothing. */
export function editIsEmpty(edit: Edit): boolean {
  return (
    edit.title === undefined &&
    edit.notes === undefined &&
    edit.clearNotes !== true &&
    (edit.prependNotes ?? "") === "" &&
    (edit.appendNotes ?? "") === "" &&
    edit.deadline === undefined &&
    edit.clearDeadline !== true &&
    edit.reminder === undefined &&
    !nonEmpty(edit.tags) &&
    edit.clearTags !== true &&
    !nonEmpty(edit.addTags) &&
    !touchesChecklist(edit)
  );
}

/** checkEdit refuses an edit that contradicts itself or that the item cannot take. */
export function checkEdit(edit: Edit, target: Item): void {
  if (editIsEmpty(edit)) throw new InputError("nothing to edit: set at least one attribute");
  if (edit.notes !== undefined && edit.clearNotes === true) {
    throw new InputError("notes and clear notes are mutually exclusive");
  }
  if (edit.deadline !== undefined && edit.clearDeadline === true) {
    throw new InputError("deadline and clear deadline are mutually exclusive");
  }
  if (nonEmpty(edit.tags) && edit.clearTags === true) {
    throw new InputError("tags and clear tags are mutually exclusive");
  }
  if (nonEmpty(edit.checklist) && edit.clearChecklist === true) {
    throw new InputError("checklist and clear checklist are mutually exclusive");
  }
  if (touchesChecklist(edit) && target.type === "project") {
    throw new InputError(`${goQuote(target.title)} is a project, and only todos have a checklist`);
  }
}

function nonEmpty(values: readonly string[] | undefined): boolean {
  return values !== undefined && values.length > 0;
}

/** formatTimeOfDay writes a reminder time as HH:MM, as the read model reports it. */
export function formatTimeOfDay(time: TimeOfDay): string {
  return `${String(time.hour).padStart(2, "0")}:${String(time.minute).padStart(2, "0")}`;
}

const statusCodes: Readonly<Record<Status, number>> = {
  incomplete: statusOpen,
  canceled: statusCanceled,
  completed: statusCompleted,
};

/** statusCode returns the status column value a status name stands for. */
export function statusCode(status: Status): number {
  return statusCodes[status];
}

// The unchanged checks answer true only when the item provably stays as it is: a false negative costs one
// write the app ignores, while a false positive would drop a change.

/** statusUnchanged reports whether an item already has the status complete would give it. */
export function statusUnchanged(item: Item, status: Status): boolean {
  return item.status === statusCodes[status];
}

/** scheduleUnchanged reports whether an item is already scheduled as asked. */
export function scheduleUnchanged(item: Item, schedule: Schedule, today: CalendarDay): boolean {
  const reminder = schedule.reminder === undefined ? undefined : formatTimeOfDay(schedule.reminder);
  if (item.reminder !== reminder) return false;
  const evening = item.type === "todo" && item.evening;
  const { when } = schedule;
  if (when.kind === "anytime") return item.start === startAnytime && item.startDate === undefined;
  if (when.kind === "someday") return item.start === startSomeday && item.startDate === undefined;
  if (when.kind === "evening") {
    return evening && item.start === startAnytime && item.startDate === today;
  }
  if (evening || item.startDate !== when.day || when.day < today) return false;
  // A project's This Evening bucket is not read, so a project for today is never known to be unchanged.
  if (item.type === "project" && when.day === today) return false;
  return item.start === (when.day === today ? startAnytime : startSomeday);
}

/** moveUnchanged reports whether an item is already where a move would put it. */
export function moveUnchanged(item: Item, destination: Destination): boolean {
  if (item.type === "project") {
    return destination.kind === "area" && item.areaUuid === destination.uuid;
  }
  if (destination.kind === "project") {
    return item.projectUuid === destination.uuid && item.headingUuid === "";
  }
  return item.projectUuid === "" && item.areaUuid === destination.uuid;
}

/** editUnchanged reports whether every part of an edit would leave the item as it is. */
export function editUnchanged(item: Item, edit: Edit): boolean {
  const checklist = item.type === "todo" ? item.checklist : [];
  return (
    (edit.title === undefined || edit.title === item.title) &&
    (edit.notes === undefined || edit.notes === item.notes) &&
    (edit.clearNotes !== true || item.notes === "") &&
    (edit.prependNotes ?? "") === "" &&
    (edit.appendNotes ?? "") === "" &&
    (edit.deadline === undefined || edit.deadline === item.deadline) &&
    (edit.clearDeadline !== true || item.deadline === undefined) &&
    (edit.reminder === undefined || formatTimeOfDay(edit.reminder) === item.reminder) &&
    (!nonEmpty(edit.tags) || sameTitles(edit.tags ?? [], item.tags)) &&
    (edit.clearTags !== true || item.tags.length === 0) &&
    (edit.addTags ?? []).every((tag) => item.tags.includes(tag)) &&
    !nonEmpty(edit.checklist) &&
    !nonEmpty(edit.prependChecklist) &&
    !nonEmpty(edit.appendChecklist) &&
    (edit.clearChecklist !== true || checklist.length === 0)
  );
}

function sameTitles(a: readonly string[], b: readonly string[]): boolean {
  const wanted = new Set(a);
  return wanted.size === new Set(b).size && b.every((title) => wanted.has(title));
}
