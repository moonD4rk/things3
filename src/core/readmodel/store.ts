import type { Clock } from "../clock.ts";
import { numberColumn, textColumn } from "../sql.ts";
import type { SqlDatabase, SqlRow, SqlValue } from "../sql.ts";
import { unpackCalendarDay, unpackClockTime } from "./calendar.ts";
import type { Calendar, CalendarDay } from "./calendar.ts";
import { areaTagsCondition, buildTaskQuery, Conditions } from "./filter.ts";
import type { TaskFilter } from "./filter.ts";
import { headingType, projectType, statusCanceled, statusCompleted, todoType } from "./model.ts";
import type {
  Area,
  ChecklistItem,
  Heading,
  Item,
  Project,
  Tag,
  TaskFields,
  Todo,
} from "./model.ts";
import { decodeRepeatRule, describeRepeat } from "./repeat.ts";

/** AreaFilter narrows an area query. */
export interface AreaFilter {
  readonly uuid?: string;
  readonly title?: string;
  readonly visible?: boolean;
  readonly tag?: string;
  readonly hasTags?: boolean;
}

/** TagFilter narrows a tag query. */
export interface TagFilter {
  readonly uuid?: string;
  readonly title?: string;
  readonly parent?: string;
}

/** TodoOptions asks a to-do query for more than the row. */
export interface TodoOptions {
  readonly checklist?: boolean;
}

// Durable Object SQLite binds at most 100 parameters per statement.
const maxParams = 90;

/** ReadModel reads a database in the Things schema: the app's own, the fixture, or a replica. */
export class ReadModel {
  /** calendar holds the account's time zone, which decides what today is. */
  readonly calendar: Calendar;
  readonly #db: SqlDatabase;
  readonly #clock: Clock;

  constructor(db: SqlDatabase, clock: Clock, calendar: Calendar) {
    this.#db = db;
    this.#clock = clock;
    this.calendar = calendar;
  }

  /** now returns the current instant in Unix seconds. */
  now(): number {
    return this.#clock.now() / 1000;
  }

  /** today returns the current day in the account's time zone. */
  today(): CalendarDay {
    return this.calendar.dayOf(this.now());
  }

  /** items runs each filter in turn and returns the to-dos and projects they find, in that order. */
  items(...filters: TaskFilter[]): Item[] {
    return filters.flatMap((filter) => this.#tasks(filter).map((row) => toItem(row)));
  }

  /** todos returns the to-dos a filter finds, whatever types it names. */
  todos(filter: TaskFilter, options: TodoOptions = {}): Todo[] {
    const rows = this.#tasks({ ...filter, types: [todoType] });
    return rows.map((row) => {
      const checklist =
        options.checklist === true && row.hasChecklist ? this.checklist(row.uuid) : [];
      return toTodo(row, checklist);
    });
  }

  /** projects returns the projects a filter finds, whatever types it names. */
  projects(filter: TaskFilter): Project[] {
    return this.#tasks({ ...filter, types: [projectType] }).map((row) => toProject(row));
  }

  /** headings returns the headings a filter finds, whatever types it names. */
  headings(filter: TaskFilter): Heading[] {
    return this.#rows({ ...filter, types: [headingType] }).map((row) => ({
      uuid: row.uuid,
      title: row.title,
      projectUuid: row.projectUuid,
      projectTitle: row.projectTitle,
    }));
  }

  /** areas returns the areas a filter finds, in sidebar order, with their tags. */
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
      uuid: text(row, "uuid"),
      title: text(row, "title"),
      tags: tags.get(text(row, "uuid")) ?? [],
    }));
  }

  /** tags returns the tags a filter finds, in sidebar order. */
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
        shortcut: text(row, "shortcut"),
      }));
  }

  /** checklist returns a to-do's checklist in order. */
  checklist(taskUuid: string): ChecklistItem[] {
    return this.#db
      .exec(
        `SELECT uuid, title, status, stopDate, creationDate, COALESCE(userModificationDate, creationDate) AS modified
FROM TMChecklistItem WHERE task = ? ORDER BY "index"`,
        taskUuid,
      )
      .map((row) => {
        const status = int(row, "status");
        const at = instant(row, "stopDate");
        return {
          uuid: text(row, "uuid"),
          title: text(row, "title"),
          status,
          createdAt: instant(row, "creationDate"),
          modifiedAt: instant(row, "modified"),
          completedAt: status === statusCompleted ? at : undefined,
          canceledAt: status === statusCanceled ? at : undefined,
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
  readonly projectUuid: string;
  readonly projectTitle: string;
  readonly headingUuid: string;
  readonly headingTitle: string;
  readonly hasTags: boolean;
  readonly hasChecklist: boolean;
  readonly evening: boolean;
  tags: readonly string[];
  readonly fields: Omit<TaskFields, "tags">;
}

function toTaskRow(row: SqlRow): TaskRow {
  const status = int(row, "status");
  const startDate = day(row, "start_date");
  const template = flag(row, "template");
  const paused = flag(row, "repeat_paused");
  const rule = decodeRepeatRule(row["repeat_rule"] ?? null);
  const reminder = numberColumn(row, "reminder_time");
  return {
    uuid: text(row, "uuid"),
    type: int(row, "type"),
    title: text(row, "title"),
    projectUuid: text(row, "project"),
    projectTitle: text(row, "project_title"),
    headingUuid: text(row, "heading"),
    headingTitle: text(row, "heading_title"),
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
      start: int(row, "start"),
      areaUuid: text(row, "area"),
      areaTitle: text(row, "area_title"),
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
  return row.type === projectType ? toProject(row) : toTodo(row, []);
}

function toTodo(row: TaskRow, checklist: readonly ChecklistItem[]): Todo {
  return {
    ...row.fields,
    type: "todo",
    tags: row.tags,
    projectUuid: row.projectUuid,
    projectTitle: row.projectTitle,
    headingUuid: row.headingUuid,
    headingTitle: row.headingTitle,
    evening: row.evening,
    checklist,
  };
}

function toProject(row: TaskRow): Project {
  return { ...row.fields, type: "project", tags: row.tags };
}

function stopped(
  status: number,
  at: number | undefined,
): { completedAt: number | undefined; canceledAt: number | undefined } {
  return {
    completedAt: status === statusCompleted ? at : undefined,
    canceledAt: status === statusCanceled ? at : undefined,
  };
}

function text(row: SqlRow, column: string): string {
  return textColumn(row, column) ?? "";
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
