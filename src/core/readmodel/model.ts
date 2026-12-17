import type { CalendarDay } from "./calendar.ts";
import type { Repeat } from "./repeat.ts";

/** todoType is the TMTask.type of a to-do. */
export const todoType = 0;
/** projectType is the TMTask.type of a project. */
export const projectType = 1;
/** headingType is the TMTask.type of a heading. */
export const headingType = 2;

/** statusOpen is the TMTask.status of an incomplete item. */
export const statusOpen = 0;
/** statusCanceled is the TMTask.status of a canceled item. */
export const statusCanceled = 2;
/** statusCompleted is the TMTask.status of a completed item. */
export const statusCompleted = 3;

/** startInbox is the TMTask.start of an item in the Inbox. */
export const startInbox = 0;
/** startAnytime is the TMTask.start of an active item. */
export const startAnytime = 1;
/** startSomeday is the TMTask.start of a shelved item, or one scheduled for a later day. */
export const startSomeday = 2;

/** statusName names a status as the tools report it. */
export function statusName(status: number): string {
  if (status === statusOpen) return "incomplete";
  if (status === statusCanceled) return "canceled";
  if (status === statusCompleted) return "completed";
  return "unknown";
}

/** startName names a start bucket as the tools report it. */
export function startName(start: number): string {
  if (start === startInbox) return "inbox";
  if (start === startAnytime) return "anytime";
  if (start === startSomeday) return "someday";
  return "unknown";
}

/** TaskFields are what todos and projects share. Instants are Unix seconds. */
export interface TaskFields {
  readonly uuid: string;
  readonly title: string;
  readonly status: number;
  readonly notes: string;
  readonly start: number;
  /** areaUuid is the area the item belongs to, inherited from its project when it has one. */
  readonly areaUuid: string;
  readonly areaTitle: string;
  readonly tags: readonly string[];
  /** startDate is the day the item is scheduled for; a repeating template's is its next occurrence. */
  readonly startDate: CalendarDay | undefined;
  readonly deadline: CalendarDay | undefined;
  /** reminder is the time of day, HH:MM. */
  readonly reminder: string | undefined;
  readonly createdAt: number | undefined;
  readonly modifiedAt: number | undefined;
  readonly completedAt: number | undefined;
  readonly canceledAt: number | undefined;
  readonly trashed: boolean;
  readonly repeating: boolean;
  /** template marks the repeating series itself, as opposed to one of its occurrences. */
  readonly template: boolean;
  readonly repeat: Repeat | undefined;
}

/** Todo is a to-do. Its project is the one it lives in, under a heading or not. */
export interface Todo extends TaskFields {
  readonly type: "todo";
  readonly projectUuid: string;
  readonly projectTitle: string;
  readonly headingUuid: string;
  readonly headingTitle: string;
  /** evening marks a to-do in the This Evening section of Today. */
  readonly evening: boolean;
  readonly checklist: readonly ChecklistItem[];
}

/** Project is a project. */
export interface Project extends TaskFields {
  readonly type: "project";
}

/** Item is a to-do or a project, for lists that mix them. */
export type Item = Todo | Project;

/** Heading is a heading inside a project. */
export interface Heading {
  readonly uuid: string;
  readonly title: string;
  readonly projectUuid: string;
  readonly projectTitle: string;
}

/** Area is an area of responsibility. */
export interface Area {
  readonly uuid: string;
  readonly title: string;
  readonly tags: readonly string[];
}

/** Tag is a tag. */
export interface Tag {
  readonly uuid: string;
  readonly title: string;
  readonly shortcut: string;
}

/** ChecklistItem is one line of a to-do's checklist. */
export interface ChecklistItem {
  readonly uuid: string;
  readonly title: string;
  readonly status: number;
  readonly createdAt: number | undefined;
  readonly modifiedAt: number | undefined;
  readonly completedAt: number | undefined;
  readonly canceledAt: number | undefined;
}

/** stoppedAt returns when an item was completed or canceled, or undefined while it is open. */
export function stoppedAt(item: TaskFields | ChecklistItem): number | undefined {
  return item.completedAt ?? item.canceledAt;
}
