import { InputError } from "../change/change.ts";
import { Operation } from "../cloud/wire.ts";
import type { CommitBody } from "../cloud/wire.ts";
import { headingType, projectType, statusOpen, todoType } from "../readmodel/model.ts";
import { goQuote } from "../quote.ts";
import { readIdList } from "../replica/codecs.ts";
import { equalFold } from "../resolve/resolve.ts";
import { numberColumn, textColumn } from "../sql.ts";
import type { SqlDatabase } from "../sql.ts";

/** Place is where a to-do sits: under a heading, in a project, in an area, or loose in a start bucket. */
export type Place =
  | { readonly kind: "heading"; readonly uuid: string }
  | { readonly kind: "project"; readonly uuid: string }
  | { readonly kind: "area"; readonly uuid: string }
  | { readonly kind: "loose"; readonly start: number };

/** ChecklistLine is a checklist item as the renderer needs it: its identifier and its position. */
export interface ChecklistLine {
  readonly uuid: string;
  readonly index: number;
}

/** indexStep is the gap the app leaves between neighbouring items of a list. */
export const indexStep = 1000;

/** ReplicaFacts answers the questions a cloud write asks of the replica beyond what the read model reports. */
export class ReplicaFacts {
  readonly #db: SqlDatabase;

  constructor(db: SqlDatabase) {
    this.#db = db;
  }

  /** tagIds resolves tag titles to identifiers, an exact title before one that differs only in case. */
  tagIds(titles: readonly string[]): string[] {
    const tags = this.#db.exec(`SELECT uuid, title FROM TMTag ORDER BY "index"`).map((row) => ({
      uuid: textColumn(row, "uuid") ?? "",
      title: textColumn(row, "title") ?? "",
    }));
    const ids: string[] = [];
    for (const title of titles) {
      const tag =
        tags.find((candidate) => candidate.title === title) ??
        tags.find((candidate) => equalFold(candidate.title, title));
      if (tag === undefined) {
        throw new InputError(
          `tag ${goQuote(title)} does not exist; Things Cloud writes use existing tags, so create it in Things first`,
        );
      }
      if (!ids.includes(tag.uuid)) ids.push(tag.uuid);
    }
    return ids;
  }

  /** taskTagIds returns the identifiers of an item's tags. */
  taskTagIds(uuid: string): string[] {
    return this.#db
      .exec("SELECT tags FROM TMTaskTag WHERE tasks = ? ORDER BY rowid", uuid)
      .map((row) => textColumn(row, "tags") ?? "");
  }

  /** checklist returns a to-do's checklist lines in order. */
  checklist(uuid: string): ChecklistLine[] {
    return this.#db
      .exec(`SELECT uuid, "index" FROM TMChecklistItem WHERE task = ? ORDER BY "index"`, uuid)
      .map((row) => ({
        uuid: textColumn(row, "uuid") ?? "",
        index: numberColumn(row, "index") ?? 0,
      }));
  }

  /** todoIndex returns the position after the last to-do of a place, where the app appends a new one. */
  todoIndex(place: Place): number {
    const where = {
      heading: "heading = ?",
      project: "project = ? AND heading IS NULL",
      area: "area = ? AND project IS NULL AND heading IS NULL",
      loose: "start = ? AND area IS NULL AND project IS NULL AND heading IS NULL",
    }[place.kind];
    const [row] = this.#db.exec(
      `SELECT max("index") AS last FROM TMTask WHERE type = ? AND trashed = 0 AND ${where}`,
      todoType,
      place.kind === "loose" ? place.start : place.uuid,
    );
    const last = row === undefined ? null : numberColumn(row, "last");
    return last === null ? 0 : last + indexStep;
  }

  /** projectIndex returns the position before the first project of an area, or of no area, where the app puts a new one. */
  projectIndex(area: string | undefined): number {
    const [row] = this.#db.exec(
      `SELECT min("index") AS first FROM TMTask WHERE type = ? AND trashed = 0 AND area IS ?`,
      projectType,
      area ?? null,
    );
    const first = row === undefined ? null : numberColumn(row, "first");
    return first === null ? 0 : first - indexStep;
  }

  /** openTodos counts a project's open to-dos, under its headings or not. */
  openTodos(project: string): number {
    const [row] = this.#db.exec(
      `SELECT COUNT(*) AS count FROM TMTask
WHERE type = ? AND status = ? AND trashed = 0
  AND (project = ? OR heading IN (SELECT uuid FROM TMTask WHERE project = ? AND type = ?))`,
      todoType,
      statusOpen,
      project,
      project,
      headingType,
    );
    return row === undefined ? 0 : (numberColumn(row, "count") ?? 0);
  }

  /** openHeadings returns a project's headings that are not archived. */
  openHeadings(project: string): string[] {
    return this.#db
      .exec(
        `SELECT uuid FROM TMTask WHERE project = ? AND type = ? AND status = ? AND trashed = 0 ORDER BY "index"`,
        project,
        headingType,
        statusOpen,
      )
      .map((row) => textColumn(row, "uuid") ?? "");
  }

  /** hasIssues reports whether a sync could not apply a change the history holds for an object or its checklist. */
  hasIssues(uuid: string): boolean {
    const [row] = this.#db.exec(
      `SELECT 1 AS found FROM sync_issues
WHERE object = ? OR object IN (SELECT uuid FROM TMChecklistItem WHERE task = ?) LIMIT 1`,
      uuid,
      uuid,
    );
    return row !== undefined;
  }

  /** containerProblem says why the project or heading a to-do sits in keeps it from being written, if one does. */
  containerProblem(uuid: string): string | undefined {
    const [row] = this.#db.exec(
      `SELECT HEADING.trashed AS heading_trashed, PROJECT.trashed AS project_trashed,
  PROJECT.rt1_recurrenceRule IS NOT NULL OR PROJECT.rt1_repeatingTemplate IS NOT NULL AS project_repeats
FROM TMTask TASK
LEFT JOIN TMTask HEADING ON HEADING.uuid = TASK.heading
LEFT JOIN TMTask PROJECT ON PROJECT.uuid = COALESCE(TASK.project, HEADING.project)
WHERE TASK.uuid = ?`,
      uuid,
    );
    if (row === undefined) return undefined;
    if (numberColumn(row, "heading_trashed") === 1 || numberColumn(row, "project_trashed") === 1) {
      return "is in a project in the Trash";
    }
    if (numberColumn(row, "project_repeats") === 1) return "belongs to a repeating project";
    return undefined;
  }

  /** exists reports whether the replica holds an object as a to-do, project, heading, or checklist item. */
  exists(uuid: string): boolean {
    const [row] = this.#db.exec(
      `SELECT 1 AS found FROM TMTask WHERE uuid = ? UNION ALL SELECT 1 FROM TMChecklistItem WHERE uuid = ? LIMIT 1`,
      uuid,
      uuid,
    );
    return row !== undefined;
  }

  /**
   * checkReferences refuses a commit that points at a project, heading, area, tag, or to-do the replica does not
   * hold live, which a sync since the lookup, or another device, may have taken away.
   */
  checkReferences(body: CommitBody): void {
    const created = new Set(
      Object.entries(body)
        .filter(([, change]) => change.t === Operation.create)
        .map(([id]) => id),
    );
    const tasks = (value: unknown): string[] =>
      (readIdList(value ?? []) ?? []).filter((id) => !created.has(id));
    for (const change of Object.values(body)) {
      for (const id of tasks(change.p["pr"])) this.#requireTask(id, projectType, "project");
      for (const id of tasks(change.p["agr"])) this.#requireTask(id, headingType, "heading");
      for (const id of tasks(change.p["ts"])) this.#requireTask(id, todoType, "to-do");
      for (const id of readIdList(change.p["ar"] ?? []) ?? []) this.#require("TMArea", id, "area");
      for (const id of readIdList(change.p["tg"] ?? []) ?? []) this.#require("TMTag", id, "tag");
    }
  }

  #requireTask(uuid: string, type: number, kind: string): void {
    const [row] = this.#db.exec(
      `SELECT TASK.type AS type, TASK.trashed OR coalesce(PROJECT.trashed, 0) AS trashed,
  TASK.rt1_recurrenceRule IS NOT NULL OR PROJECT.rt1_recurrenceRule IS NOT NULL AS template
FROM TMTask TASK LEFT JOIN TMTask PROJECT ON PROJECT.uuid = TASK.project
WHERE TASK.uuid = ?`,
      uuid,
    );
    if (
      row === undefined ||
      numberColumn(row, "type") !== type ||
      numberColumn(row, "trashed") !== 0 ||
      numberColumn(row, "template") !== 0
    ) {
      throw gone(kind, uuid);
    }
  }

  #require(table: string, uuid: string, kind: string): void {
    const [row] = this.#db.exec(`SELECT 1 AS found FROM ${table} WHERE uuid = ?`, uuid);
    if (row === undefined) throw gone(kind, uuid);
  }
}

function gone(kind: string, uuid: string): InputError {
  return new InputError(
    `things3: the ${kind} ${goQuote(uuid)} is no longer in Things, or is in the Trash or a repeating series; nothing was sent`,
  );
}
