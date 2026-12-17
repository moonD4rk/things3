import type { CalendarDay } from "./calendar.ts";
import type { Repeat } from "./repeat.ts";

/** Whether an item is still to do, or how it was closed. */
export type Status = "incomplete" | "canceled" | "completed";

/** Whether a string names a status. */
export function isStatus(value: string): value is Status {
  return value === "incomplete" || value === "canceled" || value === "completed";
}

/** Where an item waits until it is scheduled: the Inbox, Anytime, or Someday. */
export type Start = "inbox" | "anytime" | "someday";

/** The kinds of row the app's task table holds. */
export type TaskType = "todo" | "project" | "heading";

/** Another object an item points at. */
export interface Ref {
  readonly uuid: string;
  readonly title: string;
}

/** What todos and projects share. Instants are Unix seconds. */
export interface TaskFields {
  readonly uuid: string;
  readonly title: string;
  readonly status: Status | "unknown";
  readonly notes: string;
  readonly start: Start | "unknown";
  /** The area the item belongs to, inherited from its project when it has one. */
  readonly area: Ref | undefined;
  readonly tags: readonly string[];
  /** The day the item is scheduled for; a repeating template's is its next occurrence. */
  readonly startDate: CalendarDay | undefined;
  readonly deadline: CalendarDay | undefined;
  /** The time of day, HH:MM. */
  readonly reminder: string | undefined;
  readonly createdAt: number | undefined;
  readonly modifiedAt: number | undefined;
  readonly completedAt: number | undefined;
  readonly canceledAt: number | undefined;
  readonly trashed: boolean;
  readonly repeating: boolean;
  /** Marks the repeating series itself, as opposed to one of its occurrences. */
  readonly template: boolean;
  readonly repeat: Repeat | undefined;
}

/** A to-do. Its project is the one it lives in, under a heading or not. */
export interface Todo extends TaskFields {
  readonly type: "todo";
  readonly project: Ref | undefined;
  readonly heading: Ref | undefined;
  /** Marks a to-do in the This Evening section of Today. */
  readonly evening: boolean;
  readonly checklist: readonly ChecklistItem[];
}

/** A project, which holds to-dos and headings. */
export interface Project extends TaskFields {
  readonly type: "project";
}

/** A to-do or a project, for lists that mix them. */
export type Item = Todo | Project;

/** A heading inside a project. */
export interface Heading {
  readonly type: "heading";
  readonly uuid: string;
  readonly title: string;
  readonly project: Ref | undefined;
}

/** An area of responsibility. */
export interface Area {
  readonly type: "area";
  readonly uuid: string;
  readonly title: string;
  readonly tags: readonly string[];
}

/** A tag, with the key that applies it in the app. */
export interface Tag {
  readonly uuid: string;
  readonly title: string;
  readonly shortcut: string | undefined;
}

/** One line of a to-do's checklist. */
export interface ChecklistItem {
  readonly uuid: string;
  readonly title: string;
  readonly status: Status | "unknown";
  readonly createdAt: number | undefined;
  readonly modifiedAt: number | undefined;
  readonly completedAt: number | undefined;
  readonly canceledAt: number | undefined;
}

/** Returns when an item was completed or canceled, or undefined while it is open. */
export function stoppedAt(item: TaskFields | ChecklistItem): number | undefined {
  return item.completedAt ?? item.canceledAt;
}
