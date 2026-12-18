import {
  decodeBoolean,
  decodeDay,
  decodeFirstId,
  decodeInteger,
  decodeJson,
  decodeReal,
  decodeText,
  decodeTime,
} from "./codecs.ts";
import type { Decoded } from "./codecs.ts";

/** Codec names how a wire property becomes a column value; `note` needs the current text (see fold). */
export type Codec =
  | "text"
  | "integer"
  | "real"
  | "boolean"
  | "day"
  | "time"
  | "firstId"
  | "json"
  | "note";

/** ColumnMapping maps one wire property key to one column of the app's table. */
export interface ColumnMapping {
  readonly key: string;
  readonly column: string;
  readonly codec: Codec;
}

/** TagMapping maps a wire tag list to the rows of a link table. */
export interface TagMapping {
  readonly key: string;
  readonly table: string;
  readonly owner: string;
}

/** EntityMapping maps one entity kind, whatever its version, to its table in the app's schema. */
export interface EntityMapping {
  readonly entity: string;
  readonly table: string;
  readonly columns: readonly ColumnMapping[];
  readonly tags: TagMapping | undefined;
  /** ignored lists wire keys the replica deliberately leaves to the raw pages. */
  readonly ignored: readonly string[];
}

const task: EntityMapping = {
  entity: "Task",
  table: "TMTask",
  columns: [
    { key: "tt", column: "title", codec: "text" },
    { key: "nt", column: "notes", codec: "note" },
    { key: "tp", column: "type", codec: "integer" },
    { key: "ss", column: "status", codec: "integer" },
    { key: "sp", column: "stopDate", codec: "real" },
    { key: "st", column: "start", codec: "integer" },
    { key: "sr", column: "startDate", codec: "day" },
    { key: "tir", column: "todayIndexReferenceDate", codec: "day" },
    { key: "dd", column: "deadline", codec: "day" },
    { key: "dds", column: "deadlineSuppressionDate", codec: "day" },
    { key: "do", column: "t2_deadlineOffset", codec: "integer" },
    { key: "tr", column: "trashed", codec: "boolean" },
    { key: "ix", column: "index", codec: "integer" },
    { key: "ti", column: "todayIndex", codec: "integer" },
    { key: "cd", column: "creationDate", codec: "real" },
    { key: "md", column: "userModificationDate", codec: "real" },
    { key: "ar", column: "area", codec: "firstId" },
    { key: "pr", column: "project", codec: "firstId" },
    { key: "agr", column: "heading", codec: "firstId" },
    { key: "rt", column: "rt1_repeatingTemplate", codec: "firstId" },
    { key: "rr", column: "rt1_recurrenceRule", codec: "json" },
    { key: "icsd", column: "rt1_instanceCreationStartDate", codec: "day" },
    { key: "icp", column: "rt1_instanceCreationPaused", codec: "boolean" },
    { key: "icc", column: "rt1_instanceCreationCount", codec: "integer" },
    { key: "acrd", column: "rt1_afterCompletionReferenceDate", codec: "day" },
    { key: "rp", column: "repeater", codec: "json" },
    { key: "sb", column: "startBucket", codec: "integer" },
    { key: "ato", column: "reminderTime", codec: "time" },
    { key: "lai", column: "lastReminderInteractionDate", codec: "real" },
    { key: "lt", column: "leavesTombstone", codec: "boolean" },
  ],
  tags: { key: "tg", table: "TMTaskTag", owner: "tasks" },
  ignored: ["xx", "dl", "rmd"],
};

const checklistItem: EntityMapping = {
  entity: "ChecklistItem",
  table: "TMChecklistItem",
  columns: [
    { key: "tt", column: "title", codec: "text" },
    { key: "ss", column: "status", codec: "integer" },
    { key: "sp", column: "stopDate", codec: "real" },
    { key: "ix", column: "index", codec: "integer" },
    { key: "cd", column: "creationDate", codec: "real" },
    { key: "md", column: "userModificationDate", codec: "real" },
    { key: "ts", column: "task", codec: "firstId" },
    { key: "lt", column: "leavesTombstone", codec: "boolean" },
  ],
  tags: undefined,
  ignored: ["xx"],
};

const area: EntityMapping = {
  entity: "Area",
  table: "TMArea",
  columns: [
    { key: "tt", column: "title", codec: "text" },
    { key: "ix", column: "index", codec: "integer" },
  ],
  tags: { key: "tg", table: "TMAreaTag", owner: "areas" },
  ignored: ["xx"],
};

const tag: EntityMapping = {
  entity: "Tag",
  table: "TMTag",
  columns: [
    { key: "tt", column: "title", codec: "text" },
    { key: "sh", column: "shortcut", codec: "text" },
    { key: "pn", column: "parent", codec: "firstId" },
    { key: "ix", column: "index", codec: "integer" },
  ],
  tags: undefined,
  ignored: ["xx"],
};

/** entityMappings are the entity kinds the replica keeps, by name without version. */
export const entityMappings: ReadonlyMap<string, EntityMapping> = new Map(
  [task, checklistItem, area, tag].map((mapping) => [mapping.entity, mapping]),
);

/** objectTables are the tables that hold objects by identifier, which a tombstone may name. */
export const objectTables: readonly string[] = [task, checklistItem, area, tag].map((m) => m.table);

/** linkTables are the tag link tables with the column that names the owning object. */
export const linkTables: readonly TagMapping[] = [task.tags, area.tags].filter(
  (link): link is TagMapping => link !== undefined,
);

/** ignoredEntities are kinds the replica deliberately leaves to the raw pages. */
export const ignoredEntities: readonly string[] = ["Settings", "Command"];

const decoders: Readonly<Record<Exclude<Codec, "note">, (value: unknown) => Decoded>> = {
  text: decodeText,
  integer: decodeInteger,
  real: decodeReal,
  boolean: decodeBoolean,
  day: decodeDay,
  time: decodeTime,
  firstId: decodeFirstId,
  json: decodeJson,
};

/** decodeColumn converts a wire value for every codec but `note`, which fold applies itself. */
export function decodeColumn(codec: Exclude<Codec, "note">, value: unknown): Decoded {
  return decoders[codec](value);
}
