import type { CalendarDay } from "./calendar.ts";
import type { Repeat } from "./repeat.ts";

/** The TMTask.type of a to-do. */
export const todoType = 0;
/** The TMTask.type of a project. */
export const projectType = 1;
/** The TMTask.type of a heading. */
export const headingType = 2;

/** The TMTask.status of an incomplete item. */
export const statusOpen = 0;
/** The TMTask.status of a canceled item. */
export const statusCanceled = 2;
/** The TMTask.status of a completed item. */
export const statusCompleted = 3;

/** The TMTask.start of an item in the Inbox. */
export const startInbox = 0;
/** The TMTask.start of an active item. */
export const startAnytime = 1;
/** The TMTask.start of a shelved item, or one scheduled for a later day. */
export const startSomeday = 2;

/** Names a status as the tools report it. */
export function statusName(status: number): string {
  if (status === statusOpen) return "incomplete";
  if (status === statusCanceled) return "canceled";
  if (status === statusCompleted) return "completed";
  return "unknown";
}

/** Names a start bucket as the tools report it. */
export function startName(start: number): string {
  if (start === startInbox) return "inbox";
  if (start === startAnytime) return "anytime";
  if (start === startSomeday) return "someday";
  return "unknown";
}

/** What todos and projects share. Instants are Unix seconds. */
export interface TaskFields {
  readonly uuid: string;
  readonly title: string;
  readonly status: number;
  readonly notes: string;
  readonly start: number;
  /** The area the item belongs to, inherited from its project when it has one. */
  readonly areaUuid: string;
  readonly areaTitle: string;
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
  readonly projectUuid: string;
  readonly projectTitle: string;
  readonly headingUuid: string;
  readonly headingTitle: string;
  /** Marks a to-do in the This Evening section of Today. */
  readonly evening: boolean;
  readonly checklist: readonly ChecklistItem[];
}

/** A project. */
export interface Project extends TaskFields {
  readonly type: "project";
}

/** A to-do or a project, for lists that mix them. */
export type Item = Todo | Project;

/** A heading inside a project. */
export interface Heading {
  readonly uuid: string;
  readonly title: string;
  readonly projectUuid: string;
  readonly projectTitle: string;
}

/** An area of responsibility. */
export interface Area {
  readonly uuid: string;
  readonly title: string;
  readonly tags: readonly string[];
}

/** A tag. */
export interface Tag {
  readonly uuid: string;
  readonly title: string;
  readonly shortcut: string;
}

/** One line of a to-do's checklist. */
export interface ChecklistItem {
  readonly uuid: string;
  readonly title: string;
  readonly status: number;
  readonly createdAt: number | undefined;
  readonly modifiedAt: number | undefined;
  readonly completedAt: number | undefined;
  readonly canceledAt: number | undefined;
}

/** Returns when an item was completed or canceled, or undefined while it is open. */
export function stoppedAt(item: TaskFields | ChecklistItem): number | undefined {
  return item.completedAt ?? item.canceledAt;
}
