import type { TimeOfDay } from "../change/change.ts";
import { Operation } from "../cloud/wire.ts";
import type { WireChange } from "../cloud/wire.ts";
import { splitDay } from "../readmodel/calendar.ts";
import type { CalendarDay } from "../readmodel/calendar.ts";
import { crc32 } from "../replica/notes.ts";

/** ValidatedWrites names what the write shapes were captured from: entity versions, schema, and app build. */
export interface ValidatedWrites {
  readonly schema: number;
  readonly task: string;
  readonly checklistItem: string;
  readonly app: string;
  readonly captured: CalendarDay;
}

/** validatedWrites pins every write to the entity versions and history schema of the native captures. */
export const validatedWrites: ValidatedWrites = {
  schema: 301,
  task: "Task7",
  checklistItem: "ChecklistItem3",
  app: "ThingsMac/32500508",
  captured: "2026-12-16",
};

/** WireNote is a note as a full text, the only form writes send. */
export interface WireNote {
  readonly _t: "tx";
  readonly t: 1;
  readonly ch: number;
  readonly v: string;
}

/** wireDay writes a day as the wire carries it: Unix seconds at midnight UTC. */
export function wireDay(day: CalendarDay): number {
  const [year, month, date] = splitDay(day);
  const midnight = new Date(0);
  midnight.setUTCFullYear(year, month - 1, date);
  return midnight.getTime() / 1000;
}

/** wireTime writes a reminder time as seconds after midnight. */
export function wireTime(time: TimeOfDay): number {
  return time.hour * 3600 + time.minute * 60;
}

/** wireInstant writes an instant, in milliseconds, as the wire's fractional seconds. */
export function wireInstant(ms: number): number {
  return ms / 1000;
}

/** wireNote writes a note as full text with the CRC-32 of its UTF-8 bytes, as the app does. */
export function wireNote(text: string): WireNote {
  return { _t: "tx", t: 1, ch: crc32(new TextEncoder().encode(text)), v: text };
}

/** NewTask is what a created task carries beyond the defaults every create shares. Days and times are wire values. */
export interface NewTask {
  readonly type: number;
  readonly title: string;
  readonly notes: string;
  readonly start: number;
  readonly startDay: number | null;
  readonly evening: boolean;
  readonly deadline: number | null;
  readonly reminder: number | null;
  readonly project?: string | undefined;
  readonly heading?: string | undefined;
  readonly area?: string | undefined;
  readonly tags: readonly string[];
  readonly index: number;
  readonly now: number;
}

/**
 * newTask builds the create of a to-do or project: the complete property set the app writes, in its order. The
 * day it enters Today, `tir`, is its start day or else its deadline, the earlier when both are set.
 */
export function newTask(task: NewTask): WireChange {
  return {
    t: Operation.create,
    e: validatedWrites.task,
    p: {
      tp: task.type,
      sr: task.startDay,
      dds: null,
      rt: [],
      rmd: null,
      ss: 0,
      tr: false,
      dl: [],
      icp: false,
      st: task.start,
      ar: listOf(task.area),
      tt: task.title,
      do: 0,
      lai: null,
      tir: todayReference(task.startDay, task.deadline),
      tg: task.tags,
      agr: listOf(task.heading),
      ix: task.index,
      cd: task.now,
      lt: false,
      icc: 0,
      md: task.now,
      ti: 0,
      dd: task.deadline,
      ato: task.reminder,
      nt: wireNote(task.notes),
      icsd: null,
      pr: listOf(task.project),
      rp: null,
      acrd: null,
      sp: null,
      sb: task.evening ? 1 : 0,
      rr: null,
      xx: { sn: {}, _t: "oo" },
    },
  };
}

/** NewChecklistItem is one checklist line to create. */
export interface NewChecklistItem {
  readonly title: string;
  readonly task: string;
  readonly index: number;
  readonly now: number;
}

/** newChecklistItem builds the create of a checklist item with the complete property set the app writes. */
export function newChecklistItem(item: NewChecklistItem): WireChange {
  return {
    t: Operation.create,
    e: validatedWrites.checklistItem,
    p: {
      cd: item.now,
      md: item.now,
      tt: item.title,
      ss: 0,
      sp: null,
      ix: item.index,
      ts: [item.task],
      lt: false,
      xx: { sn: {}, _t: "oo" },
    },
  };
}

/** TaskPatch is the closed set of task properties a modify may carry; anything else is never sent. */
export interface TaskPatch {
  readonly tt?: string;
  readonly nt?: WireNote;
  readonly ss?: number;
  readonly sp?: number | null;
  readonly st?: number;
  readonly sr?: number | null;
  readonly tir?: number | null;
  readonly sb?: number;
  readonly dd?: number | null;
  readonly ato?: number | null;
  readonly tg?: readonly string[];
  readonly pr?: readonly string[];
  readonly ar?: readonly string[];
  readonly agr?: readonly string[];
  readonly ix?: number;
}

/** modifyTask builds a modify of a task: only the properties that change, stamped with the modification time. */
export function modifyTask(patch: TaskPatch, now: number): WireChange {
  return { t: Operation.modify, e: validatedWrites.task, p: { ...patch, md: now } };
}

/** removeChecklistItem builds the delete of a checklist item. */
export function removeChecklistItem(): WireChange {
  return { t: Operation.delete, e: validatedWrites.checklistItem, p: {} };
}

/** todayReference returns the day an item enters Today, as the app records it in `tir`. */
export function todayReference(startDay: number | null, deadline: number | null): number | null {
  if (startDay === null) return deadline;
  if (deadline === null) return startDay;
  return Math.min(startDay, deadline);
}

function listOf(id: string | undefined): readonly string[] {
  return id === undefined ? [] : [id];
}
