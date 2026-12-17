import type { SqlValue } from "../sql.ts";
import { nonEmpty } from "../text.ts";
import { addDays, packCalendarDay } from "./calendar.ts";
import type { Calendar, CalendarDay } from "./calendar.ts";
import { startCodes, statusCodes, typeCodes } from "./codes.ts";
import type { Start, Status, TaskType } from "./model.ts";

/** Selects how a task query treats the Trash; excluded also drops items inside a trashed project. */
export type TrashScope = "excluded" | "only" | "any";

/** Selects how a task query treats repeating templates, the rows that schedule a series. */
export type TemplateScope = "excluded" | "only" | "any";

/** An ORDER BY of a task query, each matched against the order the app lists items in. */
export type TaskOrder =
  | "sidebar"
  | "today"
  | "upcoming"
  | "deadline"
  | "stoppedFirst"
  | "modifiedFirst";

/** Tests a date: that it exists, that it is past or future, or how it compares with a day. */
export type DateFilter =
  | { readonly exists: boolean }
  | { readonly relative: "future" | "past" }
  | { readonly operator: "=" | "<" | "<=" | ">" | ">="; readonly day: CalendarDay };

/** Every condition a task query can carry; an unset field does not filter. */
export interface TaskFilter {
  readonly uuid?: string | undefined;
  readonly uuidPrefix?: string | undefined;
  readonly title?: string | undefined;
  readonly types?: readonly TaskType[] | undefined;
  readonly status?: Status | undefined;
  /** Keeps completed and canceled tasks; status takes precedence. */
  readonly closed?: boolean | undefined;
  readonly start?: Start | undefined;
  readonly area?: string | undefined;
  readonly hasArea?: boolean | undefined;
  readonly project?: string | undefined;
  readonly hasProject?: boolean | undefined;
  readonly heading?: string | undefined;
  readonly hasHeading?: boolean | undefined;
  readonly tag?: string | undefined;
  readonly hasTags?: boolean | undefined;
  readonly trash?: TrashScope | undefined;
  readonly templates?: TemplateScope | undefined;
  readonly startDate?: DateFilter | undefined;
  readonly stopDate?: DateFilter | undefined;
  readonly deadline?: DateFilter | undefined;
  /** Keeps tasks created strictly after this instant, in Unix seconds. */
  readonly createdAfter?: number | undefined;
  readonly search?: string | undefined;
  /** Keeps the tasks the app lists in Today. */
  readonly inToday?: boolean | undefined;
  /** Keeps the tasks the app files under a future day in Upcoming. */
  readonly inUpcoming?: boolean | undefined;
  /** Drops tasks of a Someday project, as Anytime does. */
  readonly containerNotSomeday?: boolean | undefined;
  /** Drops tasks of a closed project, which the Logbook folds into the project. */
  readonly containerOpen?: boolean | undefined;
  /** Drops tasks of a trashed project, which the Trash folds into the project. */
  readonly containerNotTrashed?: boolean | undefined;
  readonly order?: TaskOrder | undefined;
  readonly limit?: number | undefined;
}

/** A SQL statement with its bound parameters. */
export interface Query {
  readonly sql: string;
  readonly params: readonly SqlValue[];
}

/** Anchors relative filters: today, and the zone that turns instants into days. */
export interface QueryContext {
  readonly today: CalendarDay;
  readonly calendar: Calendar;
}

// A todo under a heading has no project of its own; it belongs to the heading's project.
const projectUuid = "COALESCE(PROJECT.uuid, PROJECT_OF_HEADING.uuid)";
const projectTitle = "COALESCE(PROJECT.title, PROJECT_OF_HEADING.title)";
// Only loose todos and projects carry an area; everything inside a project inherits the project's.
const areaUuid = "COALESCE(TASK.area, PROJECT.area, PROJECT_OF_HEADING.area)";
const firstRealDay = packCalendarDay("0002-01-01");
// A repeating template's next occurrence plays its start date; old databases store 0001-01-01 there.
const startDate = `CASE WHEN TASK.rt1_recurrenceRule IS NULL THEN TASK.startDate WHEN TASK.rt1_nextInstanceStartDate >= ${firstRealDay} THEN TASK.rt1_nextInstanceStartDate END`;
// A task outside any project counts as sitting in an active, open, live one.
const projectStart = "COALESCE(PROJECT.start, PROJECT_OF_HEADING.start, 1)";
const projectStatus = "COALESCE(PROJECT.status, PROJECT_OF_HEADING.status, 0)";
const projectTrashed = "COALESCE(PROJECT.trashed, PROJECT_OF_HEADING.trashed, 0)";
const upcomingDate = `COALESCE((${startDate}), TASK.deadline)`;
const hasChecklist = "EXISTS (SELECT 1 FROM TMChecklistItem ITEM WHERE ITEM.task = TASK.uuid)";

/** An EXISTS test over a task's tags, narrowed by cond; a dangling link never passes. */
function taskTagsCondition(cond = ""): string {
  return tagLinkCondition("TMTaskTag", "tasks", "TASK.uuid", cond);
}

/** TaskTagsCondition for an area's tags. */
export function areaTagsCondition(cond = ""): string {
  return tagLinkCondition("TMAreaTag", "areas", "AREA.uuid", cond);
}

function tagLinkCondition(table: string, owner: string, ownerColumn: string, cond: string): string {
  const narrowed = cond === "" ? "" : ` AND ${cond}`;
  return `EXISTS (SELECT 1 FROM ${table} LINK JOIN TMTag TAG ON TAG.uuid = LINK.tags WHERE LINK.${owner} = ${ownerColumn}${narrowed})`;
}

/** Collects the conditions of a WHERE clause and the values they bind. */
export class Conditions {
  readonly #conditions: string[] = [];
  readonly #params: SqlValue[] = [];

  /** Appends a condition and the values its placeholders bind. */
  add(condition: string, ...params: SqlValue[]): void {
    this.#conditions.push(condition);
    this.#params.push(...params);
  }

  /** Adds column = value when value is set, else the existence test when exists is set. */
  equal(column: string, value: string | undefined, exists?: boolean): void {
    if (value !== undefined) this.add(`${column} = ?`, value);
    else if (exists !== undefined) this.add(`${column} IS ${exists ? "NOT " : ""}NULL`);
  }

  /** Adds a boolean column test that reads NULL as nullDefault. */
  truthy(column: string, value: boolean | undefined, nullDefault: 0 | 1): void {
    if (value === undefined) return;
    this.add(`${value ? "" : "NOT "}IFNULL(${column}, ${nullDefault})`);
  }

  /** Adds a tag test: a title takes precedence over has or has not. */
  tagged(
    exists: (cond?: string) => string,
    title: string | undefined,
    has: boolean | undefined,
  ): void {
    if (title !== undefined) this.add(exists("TAG.title = ?"), title);
    else if (has !== undefined) this.add(`${has ? "" : "NOT "}${exists()}`);
  }

  /** Renders the conditions joined with AND, or TRUE when there are none. */
  get where(): string {
    return this.#conditions.length === 0 ? "TRUE" : this.#conditions.join("\n  AND ");
  }

  /** Lists the bound values in placeholder order. */
  get params(): readonly SqlValue[] {
    return this.#params;
  }
}

/** Matches value as a substring, folding ASCII case as LIKE does, without a LIKE pattern. */
function containsCondition(column: string): string {
  return `instr(lower(${column}), lower(?)) > 0`;
}

/** Matches value as a prefix, folding ASCII case as LIKE does. */
function prefixCondition(column: string): string {
  return `instr(lower(${column}), lower(?)) = 1`;
}

/** Renders the SELECT for a filter. */
export function buildTaskQuery(filter: TaskFilter, context: QueryContext): Query {
  const conditions = taskConditions(filter, context);
  const limit =
    filter.limit !== undefined && filter.limit > 0 ? `\nLIMIT ${Math.floor(filter.limit)}` : "";
  return {
    sql: `SELECT
  TASK.uuid,
  TASK.type,
  TASK.trashed,
  TASK.title,
  TASK.status,
  AREA.uuid AS area,
  AREA.title AS area_title,
  ${projectUuid} AS project,
  ${projectTitle} AS project_title,
  HEADING.uuid AS heading,
  HEADING.title AS heading_title,
  TASK.notes,
  ${taskTagsCondition()} AS has_tags,
  TASK.start,
  ${hasChecklist} AS has_checklist,
  ${startDate} AS start_date,
  TASK.deadline,
  TASK.reminderTime AS reminder_time,
  TASK.stopDate AS stop_date,
  TASK.creationDate AS created,
  COALESCE(TASK.userModificationDate, TASK.creationDate) AS modified,
  TASK."index",
  TASK.todayIndex AS today_index,
  TASK.startBucket AS start_bucket,
  TASK.rt1_repeatingTemplate IS NOT NULL OR TASK.rt1_recurrenceRule IS NOT NULL AS repeating,
  TASK.rt1_recurrenceRule IS NOT NULL AS template,
  COALESCE(TASK.rt1_recurrenceRule, SERIES.rt1_recurrenceRule) AS repeat_rule,
  COALESCE(TASK.rt1_instanceCreationPaused, SERIES.rt1_instanceCreationPaused) AS repeat_paused
FROM TMTask AS TASK
LEFT OUTER JOIN TMTask PROJECT ON TASK.project = PROJECT.uuid
LEFT OUTER JOIN TMTask HEADING ON TASK.heading = HEADING.uuid
LEFT OUTER JOIN TMTask PROJECT_OF_HEADING ON HEADING.project = PROJECT_OF_HEADING.uuid
LEFT OUTER JOIN TMArea AREA ON AREA.uuid = ${areaUuid}
LEFT OUTER JOIN TMTask SERIES ON TASK.rt1_repeatingTemplate = SERIES.uuid
WHERE ${conditions.where}
ORDER BY ${taskOrder(filter.order ?? "sidebar")}${limit}`,
    params: conditions.params,
  };
}

function taskConditions(filter: TaskFilter, context: QueryContext): Conditions {
  const c = new Conditions();
  const templates = filter.templates ?? "excluded";
  if (templates === "excluded") c.add("TASK.rt1_recurrenceRule IS NULL");
  if (templates === "only") c.add("TASK.rt1_recurrenceRule IS NOT NULL");
  const trash = filter.trash ?? "excluded";
  if (trash === "excluded") {
    c.add("TASK.trashed = 0");
    c.truthy("PROJECT.trashed", false, 0);
    c.truthy("PROJECT_OF_HEADING.trashed", false, 0);
  }
  if (trash === "only") c.add("TASK.trashed = 1");

  const types = (filter.types ?? []).map((type) => integer(typeCodes[type]));
  const [only, ...more] = types;
  if (only !== undefined) {
    c.add(more.length === 0 ? `TASK.type = ${only}` : `TASK.type IN (${types.join(", ")})`);
  }
  if (filter.status !== undefined) c.add(`TASK.status = ${integer(statusCodes[filter.status])}`);
  else if (filter.closed === true) c.add(`TASK.status != ${integer(statusCodes.incomplete)}`);
  if (filter.start !== undefined) c.add(`TASK.start = ${integer(startCodes[filter.start])}`);

  c.equal("TASK.uuid", filter.uuid);
  if (nonEmpty(filter.uuidPrefix)) {
    c.add(prefixCondition("TASK.uuid"), filter.uuidPrefix);
  }
  if (nonEmpty(filter.title)) {
    c.add(containsCondition("TASK.title"), filter.title);
  }

  c.equal(areaUuid, filter.area, filter.hasArea);
  c.equal(projectUuid, filter.project, filter.hasProject);
  c.equal("TASK.heading", filter.heading, filter.hasHeading);
  c.tagged(taskTagsCondition, filter.tag, filter.hasTags);

  const today = packCalendarDay(context.today);
  if (filter.inToday === true) {
    c.add(
      "((TASK.start = 1 AND TASK.startDate IS NOT NULL) OR (TASK.start = 2 AND TASK.startDate <= ?) OR (TASK.startDate IS NULL AND TASK.deadline <= ? AND TASK.deadlineSuppressionDate IS NULL))",
      today,
      today,
    );
  }
  if (filter.inUpcoming === true) {
    c.add(
      `((${startDate}) > ? OR ((${startDate}) IS NULL AND TASK.rt1_recurrenceRule IS NULL AND TASK.deadline > ?))`,
      today,
      today,
    );
  }
  if (filter.containerNotSomeday === true) c.add(`${projectStart} != 2`);
  if (filter.containerOpen === true) c.add(`${projectStatus} = 0`);
  if (filter.containerNotTrashed === true) c.add(`${projectTrashed} = 0`);

  packedDayCondition(c, `(${startDate})`, filter.startDate, context.today);
  instantDayCondition(c, "TASK.stopDate", filter.stopDate, context);
  packedDayCondition(c, "TASK.deadline", filter.deadline, context.today);

  if (filter.createdAfter !== undefined) c.add("TASK.creationDate > ?", filter.createdAfter);
  if (nonEmpty(filter.search)) {
    c.add(
      `(${containsCondition("TASK.title")} OR ${containsCondition("TASK.notes")})`,
      filter.search,
      filter.search,
    );
  }
  return c;
}

function packedDayCondition(
  c: Conditions,
  expression: string,
  filter: DateFilter | undefined,
  today: CalendarDay,
): void {
  if (filter === undefined) return;
  if ("exists" in filter) {
    c.add(`${expression} IS ${filter.exists ? "NOT " : ""}NULL`);
  } else if ("relative" in filter) {
    c.add(`${expression} ${filter.relative === "future" ? ">" : "<="} ?`, packCalendarDay(today));
  } else {
    c.add(`${expression} ${filter.operator} ?`, packCalendarDay(clampDay(filter.day)));
  }
}

// Comparing instants, not days in SQLite's localtime, keeps a filter's meaning in any zone, a Worker's included,
// which has none.
function instantDayCondition(
  c: Conditions,
  column: string,
  filter: DateFilter | undefined,
  context: QueryContext,
): void {
  if (filter === undefined) return;
  if ("exists" in filter) {
    c.add(`${column} IS ${filter.exists ? "NOT " : ""}NULL`);
    return;
  }
  const day = "relative" in filter ? context.today : clampDay(filter.day);
  const start = context.calendar.startOf(day);
  const next = context.calendar.startOf(addDays(day, 1));
  const operator =
    "relative" in filter ? (filter.relative === "future" ? ">" : "<=") : filter.operator;
  switch (operator) {
    case "=":
      c.add(`${column} >= ? AND ${column} < ?`, start, next);
      break;
    case "<":
      c.add(`${column} < ?`, start);
      break;
    case "<=":
      c.add(`${column} < ?`, next);
      break;
    case ">":
      c.add(`${column} >= ?`, next);
      break;
    case ">=":
      c.add(`${column} >= ?`, start);
      break;
  }
}

// Both date encodings hold four-digit years; the floor is January 2 because 0001-01-01 packs to "no date", and a
// comparison with it must keep meaning the same thing.
function clampDay(day: CalendarDay): CalendarDay {
  if (day < "0001-01-02") return "0001-01-02";
  return day > "9999-12-31" ? "9999-12-31" : day;
}

const index = 'TASK."index"';
const modifiedFirst = "TASK.userModificationDate DESC";
const taskOrders: Readonly<Record<TaskOrder, string>> = {
  // On equal positions the item that entered Today most recently leads.
  today: `TASK.todayIndex, TASK.todayIndexReferenceDate DESC, ${index}`,
  upcoming: `${upcomingDate}, TASK.todayIndex, ${index}`,
  deadline: `TASK.deadline, ${index}`,
  stoppedFirst: `TASK.stopDate DESC, ${index}`,
  modifiedFirst: `${modifiedFirst}, ${index}`,
  // NULL sorts first, where the app lists whatever has no area, project, or heading.
  sidebar: `AREA."index", COALESCE(PROJECT."index", PROJECT_OF_HEADING."index"), HEADING."index", ${index}, ${modifiedFirst}`,
};

function taskOrder(order: TaskOrder): string {
  return taskOrders[order];
}

function integer(value: number): string {
  return String(Math.trunc(value));
}
