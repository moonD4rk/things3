import { entityName, Operation } from "../cloud/wire.ts";
import type { Commit } from "../cloud/wire.ts";
import { readIdList } from "../replica/codecs.ts";
import { decodeColumn, entityMappings, linkTables, objectTables } from "../replica/mapping.ts";
import type { EntityMapping, TagMapping } from "../replica/mapping.ts";
import { applyNotePatches, readNoteChange } from "../replica/notes.ts";
import { quoteIdentifier, textColumn } from "../sql.ts";
import type { SqlDatabase, SqlValue } from "../sql.ts";

/** FoldIssue records a change the replica could not apply as sent; the raw page keeps the original. */
export interface FoldIssue {
  readonly commitIndex: number;
  readonly object: string;
  readonly problem: string;
}

/** FoldReport summarizes one folded page. */
export interface FoldReport {
  readonly commits: number;
  readonly changes: number;
  readonly ignored: number;
  readonly issues: readonly FoldIssue[];
}

interface Upsert {
  readonly kind: "create" | "modify";
  readonly mapping: EntityMapping;
  readonly values: Map<string, SqlValue>;
  tags: readonly string[] | undefined;
  commitIndex: number;
}

interface Removal {
  readonly kind: "delete";
  readonly mapping: EntityMapping | undefined;
}

type Pending = Upsert | Removal;

/**
 * foldPage applies a page of commits to the replica tables. Successive changes to one object collapse
 * in memory first, so each affected row is written once. Run it inside the transaction that also
 * records the page and advances the cursor.
 */
export function foldPage(
  db: SqlDatabase,
  commits: readonly Commit[],
  firstIndex: number,
): FoldReport {
  const pending = new Map<string, Pending>();
  const issues: FoldIssue[] = [];
  let changes = 0;
  let ignored = 0;

  for (const [offset, commit] of commits.entries()) {
    const commitIndex = firstIndex + offset;
    for (const [id, item] of commit) {
      changes += 1;
      const name = entityName(item.kind);
      if (name === "Tombstone") {
        const target = item.properties["dloid"];
        if (item.operation !== Operation.create) continue;
        if (typeof target === "string") pending.set(target, { kind: "delete", mapping: undefined });
        else issues.push({ commitIndex, object: id, problem: "tombstone names no object" });
        continue;
      }
      const mapping = entityMappings.get(name);
      if (mapping === undefined) {
        ignored += 1;
        continue;
      }
      const issue = (problem: string): void => {
        issues.push({ commitIndex, object: id, problem });
      };
      switch (item.operation) {
        case Operation.create: {
          const row: Upsert = {
            kind: "create",
            mapping,
            values: new Map(),
            tags: undefined,
            commitIndex,
          };
          decodeInto(db, id, row, item.properties, issue);
          pending.set(id, row);
          break;
        }
        case Operation.modify: {
          const earlier = pending.get(id);
          if (earlier?.kind === "delete") {
            issue("modify of an object deleted earlier in the page");
            break;
          }
          if (earlier !== undefined && earlier.mapping !== mapping) {
            issue(`modify as ${mapping.entity} of an object created as ${earlier.mapping.entity}`);
            break;
          }
          const row = earlier ?? {
            kind: "modify",
            mapping,
            values: new Map(),
            tags: undefined,
            commitIndex,
          };
          row.commitIndex = commitIndex;
          decodeInto(db, id, row, item.properties, issue);
          pending.set(id, row);
          break;
        }
        case Operation.delete:
          pending.set(id, { kind: "delete", mapping });
          break;
        default:
          issue(`unknown operation ${item.operation}`);
      }
    }
  }

  for (const [id, change] of pending) {
    if (change.kind === "delete") deleteObject(db, id, change.mapping);
    else if (change.kind === "create") insertRow(db, id, change);
    else if (!updateRow(db, id, change)) {
      issues.push({
        commitIndex: change.commitIndex,
        object: id,
        problem: "modify of an object the replica does not have",
      });
    }
  }
  return { commits: commits.length, changes, ignored, issues };
}

function decodeInto(
  db: SqlDatabase,
  id: string,
  row: Upsert,
  properties: Readonly<Record<string, unknown>>,
  issue: (problem: string) => void,
): void {
  const { mapping } = row;
  for (const [key, value] of Object.entries(properties)) {
    if (key === mapping.tags?.key) {
      const tags = readIdList(value ?? []);
      if (tags === undefined) issue(`${key}: expected an identifier list`);
      else row.tags = tags;
      continue;
    }
    const column = mapping.columns.find((candidate) => candidate.key === key);
    if (column === undefined) continue;
    if (column.codec === "note") {
      applyNote(db, id, row, column.column, value, issue);
      continue;
    }
    const decoded = decodeColumn(column.codec, value);
    if (decoded.ok) row.values.set(column.column, decoded.value);
    else issue(`${key}: ${decoded.problem}`);
  }
}

function applyNote(
  db: SqlDatabase,
  id: string,
  row: Upsert,
  column: string,
  value: unknown,
  issue: (problem: string) => void,
): void {
  const change = readNoteChange(value);
  if (change.kind === "invalid") {
    issue(`notes: ${change.problem}`);
    return;
  }
  if (change.kind === "set") {
    row.values.set(column, change.text);
    return;
  }
  const base = row.values.has(column)
    ? row.values.get(column)
    : row.kind === "create"
      ? null
      : storedText(db, row.mapping.table, column, id);
  if (base === undefined) {
    issue("notes: patch for an object the replica does not have");
    return;
  }
  const patched = applyNotePatches(typeof base === "string" ? base : "", change.patches);
  if (patched.ok) row.values.set(column, patched.text);
  else issue(`notes: ${patched.problem}`);
}

function storedText(
  db: SqlDatabase,
  table: string,
  column: string,
  id: string,
): string | null | undefined {
  const [row] = db.exec(`SELECT ${quoteIdentifier(column)} FROM ${table} WHERE uuid = ?`, id);
  return row === undefined ? undefined : textColumn(row, column);
}

function insertRow(db: SqlDatabase, id: string, row: Upsert): void {
  const columns = row.mapping.columns.map((column) => column.column);
  const values = columns.map((column) => row.values.get(column) ?? null);
  const names = ["uuid", ...columns].map(quoteIdentifier).join(", ");
  const slots = ["?", ...columns.map(() => "?")].join(", ");
  db.exec(
    `INSERT OR REPLACE INTO ${row.mapping.table} (${names}) VALUES (${slots})`,
    id,
    ...values,
  );
  if (row.mapping.tags !== undefined) replaceTags(db, id, row.mapping.tags, row.tags ?? []);
}

function updateRow(db: SqlDatabase, id: string, row: Upsert): boolean {
  const assignments = [...row.values];
  const table = row.mapping.table;
  const exists =
    assignments.length > 0
      ? db.exec(
          `UPDATE ${table} SET ${assignments.map(([column]) => `${quoteIdentifier(column)} = ?`).join(", ")} WHERE uuid = ? RETURNING uuid`,
          ...assignments.map(([, value]) => value),
          id,
        ).length > 0
      : db.exec(`SELECT 1 AS found FROM ${table} WHERE uuid = ?`, id).length > 0;
  if (exists && row.tags !== undefined && row.mapping.tags !== undefined) {
    replaceTags(db, id, row.mapping.tags, row.tags);
  }
  return exists;
}

function replaceTags(db: SqlDatabase, id: string, link: TagMapping, tags: readonly string[]): void {
  db.exec(`DELETE FROM ${link.table} WHERE ${link.owner} = ?`, id);
  for (const tag of new Set(tags))
    db.exec(`INSERT INTO ${link.table} (${link.owner}, tags) VALUES (?, ?)`, id, tag);
}

function deleteObject(db: SqlDatabase, id: string, mapping: EntityMapping | undefined): void {
  for (const table of mapping === undefined ? objectTables : [mapping.table]) {
    db.exec(`DELETE FROM ${table} WHERE uuid = ?`, id);
  }
  for (const link of linkTables)
    db.exec(`DELETE FROM ${link.table} WHERE ${link.owner} = ? OR tags = ?`, id, id);
}
