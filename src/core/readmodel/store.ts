import type { Clock } from "../clock.ts";
import { numberColumn, textColumn } from "../sql.ts";
import type { SqlDatabase, SqlRow, SqlValue } from "../sql.ts";
import { unpackCalendarDay, unpackClockTime } from "./calendar.ts";
import type { Calendar, CalendarDay } from "./calendar.ts";
import { decodeStart, decodeStatus, typeCodes } from "./codes.ts";
import { areaTagsCondition, buildTaskQuery, Conditions } from "./filter.ts";
import type { TaskFilter } from "./filter.ts";
import type {
  Area,
  ChecklistItem,
  Heading,
  Item,
  Project,
  Ref,
  Tag,
  TaskFields,
  Todo,
} from "./model.ts";
import { decodeRepeatRule, describeRepeat } from "./repeat.ts";

/** Narrows an area query. */
export interface AreaFilter {
  readonly uuid?: string;
  readonly title?: string;
  readonly visible?: boolean;
  readonly tag?: string;
  readonly hasTags?: boolean;
}

/** Narrows a tag query. */
export interface TagFilter {
  readonly uuid?: string;
  readonly title?: string;
  readonly parent?: string;
}

/** Asks a to-do query for more than the row. */
export interface TodoOptions {
  readonly checklist?: boolean;
}

// Durable Object SQLite binds at most 100 parameters per statement.
const maxParams = 90;

/** Reads a database in the Things schema: the app's own, the fixture, or a replica. */
export class ReadModel {
  /** Holds the account's time zone, which decides what today is. */
  readonly calendar: Calendar;
  readonly #db: SqlDatabase;
  readonly #clock: Clock;

  constructor(db: SqlDatabase, clock: Clock, calendar: Calendar) {
    this.#db = db;
    this.#clock = clock;
    this.calendar = calendar;
  }

  /** Returns the current instant in Unix seconds. */
  now(): number {
    return this.#clock.now() / 1000;
  }

  /** Returns the current day in the account's time zone. */
  today(): CalendarDay {
    return this.calendar.dayOf(this.now());
  }

  /** Runs each filter in turn and returns the to-dos and projects they find, in that order. */
  items(...filters: TaskFilter[]): Item[] {
    return filters.flatMap((filter) => this.#tasks(filter).map((row) => toItem(row)));
  }

  /** Returns the to-dos a filter finds, whatever types it names. */
  todos(filter: TaskFilter, options: TodoOptions = {}): Todo[] {
    const rows = this.#tasks({ ...filter, types: ["todo"] });
    return rows.map((row) => {
      const checklist =
        options.checklist === true && row.hasChecklist ? this.checklist(row.uuid) : [];
      return toTodo(row, checklist);
    });
  }

  /** Returns the projects a filter finds, whatever types it names. */
  projects(filter: TaskFilter): Project[] {
    return this.#tasks({ ...filter, types: ["project"] }).map((row) => toProject(row));
  }

  /** Returns the headings a filter finds, whatever types it names. */
  headings(filter: TaskFilter): Heading[] {
    return this.#rows({ ...filter, types: ["heading"] }).map((row) => ({
      type: "heading",
      uuid: row.uuid,
      title: row.title,
      project: row.project,
    }));
  }

  /** Returns the areas a filter finds, in sidebar order, with their tags. */
  areas(filter: AreaFilter = {}): Area[] {
    const c = new Conditions();
    c.equal("AREA.uuid", filter.uuid);
    c.equal("AREA.title", filter.title);
    // NULL visible means the user never hid the area.
    c.truthy("AREA.visible", filter.visible, 1);
    c.tagged(areaTagsCondition, filter.tag, filter.hasTags);
    const rows = this.#db.exec(
      `SELECT AREA.uuid, AREA.title, ${areaTagsCondition()} AS has_tags FROM TMArea AS AREA WHERE ${c.where} ORDER BY AREA."index"`,
      ...c.params,
    );
    const tagged = rows.filter((row) => flag(row, "has_tags")).map((row) => text(row, "uuid"));
    const tags = this.#tagTitles("TMAreaTag", "areas", tagged);
    return rows.map((row) => ({
      type: "area",
      uuid: text(row, "uuid"),
      title: text(row, "title"),
      tags: tags.get(text(row, "uuid")) ?? [],
    }));
  }

  /** Returns the tags a filter finds, in sidebar order. */
  tags(filter: TagFilter = {}): Tag[] {
    const c = new Conditions();
    c.equal("uuid", filter.uuid);
    c.equal("title", filter.title);
    c.equal("parent", filter.parent);
    return this.#db
      .exec(
        `SELECT uuid, title, shortcut FROM TMTag WHERE ${c.where} ORDER BY "index"`,
        ...c.params,
      )
      .map((row) => ({
        uuid: text(row, "uuid"),
        title: text(row, "title"),
        shortcut: optionalText(row, "shortcut"),
      }));
  }

  /** Returns a to-do's checklist in order. */
  checklist(taskUuid: string): ChecklistItem[] {
    return this.#db
      .exec(
        `SELECT uuid, title, status, stopDate, creationDate, COALESCE(userModificationDate, creationDate) AS modified
FROM TMChecklistItem WHERE task = ? ORDER BY "index"`,
        taskUuid,
      )
      .map((row) => {
        const status = decodeStatus(int(row, "status"));
        const at = instant(row, "stopDate");
        return {
          uuid: text(row, "uuid"),
          title: text(row, "title"),
          status,
          createdAt: instant(row, "creationDate"),
          modifiedAt: instant(row, "modified"),
          completedAt: status === "completed" ? at : undefined,
          canceledAt: status === "canceled" ? at : undefined,
        };
      });
  }

  #tasks(filter: TaskFilter): TaskRow[] {
    const rows = this.#rows(filter);
    const tagged = rows.filter((row) => row.hasTags).map((row) => row.uuid);
    const tags = this.#tagTitles("TMTaskTag", "tasks", tagged);
    for (const row of rows) row.tags = tags.get(row.uuid) ?? [];
    return rows;
  }

  #rows(filter: TaskFilter): TaskRow[] {
    const query = buildTaskQuery(filter, { today: this.today(), calendar: this.calendar });
    return this.#db.exec(query.sql, ...query.params).map(toTaskRow);
  }

  #tagTitles(table: string, owner: string, uuids: readonly string[]): Map<string, string[]> {
    const titles = new Map<string, string[]>();
    for (let start = 0; start < uuids.length; start += maxParams) {
      const chunk = uuids.slice(start, start + maxParams);
      const rows = this.#db.exec(
        `SELECT LINK.${owner} AS owner, TAG.title FROM ${table} AS LINK LEFT OUTER JOIN TMTag TAG ON TAG.uuid = LINK.tags
WHERE LINK.${owner} IN (${chunk.map(() => "?").join(", ")}) ORDER BY TAG."index"`,
        ...chunk,
      );
      for (const row of rows) {
        const title = textColumn(row, "title");
        // A link to a deleted tag has no title.
        if (title === null) continue;
        const list = titles.get(text(row, "owner")) ?? [];
        list.push(title);
        titles.set(text(row, "owner"), list);
      }
    }
    return titles;
  }
}

interface TaskRow {
  readonly uuid: string;
  readonly type: number;
  readonly title: string;
  readonly project: Ref | undefined;
  readonly heading: Ref | undefined;
  readonly hasTags: boolean;
  readonly hasChecklist: boolean;
  readonly evening: boolean;
  tags: readonly string[];
  readonly fields: Omit<TaskFields, "tags">;
}

function toTaskRow(row: SqlRow): TaskRow {
  const status = decodeStatus(int(row, "status"));
  const startDate = day(row, "start_date");
  const template = flag(row, "template");
  const paused = flag(row, "repeat_paused");
  const rule = decodeRepeatRule(row["repeat_rule"] ?? null);
  const reminder = numberColumn(row, "reminder_time");
  return {
    uuid: text(row, "uuid"),
    type: int(row, "type"),
    title: text(row, "title"),
    project: ref(row, "project", "project_title"),
    heading: ref(row, "heading", "heading_title"),
    hasTags: flag(row, "has_tags"),
    hasChecklist: flag(row, "has_checklist"),
    // startBucket 1 is the This Evening section of Today.
    evening: numberColumn(row, "start_bucket") === 1,
    tags: [],
    fields: {
      uuid: text(row, "uuid"),
      title: text(row, "title"),
      status,
      notes: text(row, "notes"),
      start: decodeStart(int(row, "start")),
      area: ref(row, "area", "area_title"),
      startDate,
      deadline: day(row, "deadline"),
      // A reminder at midnight is 0; only NULL means none.
      reminder: reminder === null || reminder < 0 ? undefined : unpackClockTime(reminder),
      createdAt: instant(row, "created"),
      modifiedAt: instant(row, "modified"),
      ...stopped(status, instant(row, "stop_date")),
      trashed: flag(row, "trashed"),
      repeating: flag(row, "repeating"),
      template,
      repeat:
        rule === undefined
          ? undefined
          : describeRepeat(rule, paused, template, startDate !== undefined),
    },
  };
}

function toItem(row: TaskRow): Item {
  return row.type === typeCodes.project ? toProject(row) : toTodo(row, []);
}

function toTodo(row: TaskRow, checklist: readonly ChecklistItem[]): Todo {
  return {
    ...row.fields,
    type: "todo",
    tags: row.tags,
    project: row.project,
    heading: row.heading,
    evening: row.evening,
    checklist,
  };
}

function toProject(row: TaskRow): Project {
  return { ...row.fields, type: "project", tags: row.tags };
}

function stopped(
  status: string,
  at: number | undefined,
): { completedAt: number | undefined; canceledAt: number | undefined } {
  return {
    completedAt: status === "completed" ? at : undefined,
    canceledAt: status === "canceled" ? at : undefined,
  };
}

function text(row: SqlRow, column: string): string {
  return textColumn(row, column) ?? "";
}

// The app leaves a text it never set NULL, and some old rows hold "" instead.
function optionalText(row: SqlRow, column: string): string | undefined {
  const value = textColumn(row, column);
  return value === null || value === "" ? undefined : value;
}

function ref(row: SqlRow, uuidColumn: string, titleColumn: string): Ref | undefined {
  const uuid = optionalText(row, uuidColumn);
  return uuid === undefined ? undefined : { uuid, title: text(row, titleColumn) };
}

function int(row: SqlRow, column: string): number {
  return Math.trunc(numberColumn(row, column) ?? 0);
}

function flag(row: SqlRow, column: string): boolean {
  const value = numberColumn(row, column);
  return value !== null && value !== 0;
}

function day(row: SqlRow, column: string): CalendarDay | undefined {
  const value = numberColumn(row, column);
  return value === null ? undefined : unpackCalendarDay(value);
}

// The app stores 0 for an instant it never set.
function instant(row: SqlRow, column: string): number | undefined {
  const value: SqlValue | undefined = row[column];
  return typeof value === "number" && value !== 0 ? value : undefined;
}
