import { entityName, Operation } from "../cloud/wire.ts";
import type { CommitBody, WireChange } from "../cloud/wire.ts";
import { readIdList } from "../replica/codecs.ts";
import { decodeColumn, entityMappings } from "../replica/mapping.ts";
import type { EntityMapping } from "../replica/mapping.ts";
import { readNoteChange } from "../replica/notes.ts";
import { quoteIdentifier, textColumn } from "../sql.ts";
import type { SqlDatabase, SqlRow, SqlValue } from "../sql.ts";

/** Difference names one property of one object that the replica holds differently from a commit. */
export interface Difference {
  readonly object: string;
  readonly property: string;
}

/**
 * differences compares a commit with the replica, property by property through the same codecs a sync folds
 * with: an empty list means the replica holds exactly what the commit says.
 */
export function differences(db: SqlDatabase, body: CommitBody): Difference[] {
  const found: Difference[] = [];
  for (const [object, change] of Object.entries(body)) {
    for (const property of changeDifferences(db, object, change, [])) {
      found.push({ object, property });
    }
  }
  return found;
}

/**
 * prune drops from a commit's modifies each property the replica already holds, and every modify left with only
 * its modification time, as the app sends only what changes. It returns undefined when nothing is left to send.
 */
export function prune(db: SqlDatabase, body: CommitBody): CommitBody | undefined {
  const kept: Record<string, WireChange> = {};
  for (const [object, change] of Object.entries(body)) {
    if (change.t !== Operation.modify) {
      kept[object] = change;
      continue;
    }
    const changed = changedKeys(db, object, change);
    if (changed === undefined) {
      kept[object] = change;
      continue;
    }
    const properties = Object.fromEntries(
      Object.entries(change.p).filter(([key]) => key === "md" || changed.includes(key)),
    );
    if (Object.keys(properties).some((key) => key !== "md")) {
      kept[object] = { ...change, p: properties };
    }
  }
  return Object.keys(kept).length === 0 ? undefined : kept;
}

function changeDifferences(
  db: SqlDatabase,
  object: string,
  change: WireChange,
  ignored: readonly string[],
): string[] {
  const mapping = entityMappings.get(entityName(change.e));
  if (mapping === undefined) return ["kind"];
  const [row] = db.exec(`SELECT * FROM ${mapping.table} WHERE uuid = ?`, object);
  if (change.t === Operation.delete) return row === undefined ? [] : ["deleted"];
  if (row === undefined) return ["missing"];
  return propertyDifferences(db, mapping, row, object, change).flatMap((difference) =>
    difference.column === undefined || ignored.includes(difference.key) ? [] : [difference.column],
  );
}

// The keys of a modify the replica does not hold, or cannot tell, or undefined when the object cannot be compared.
function changedKeys(db: SqlDatabase, object: string, change: WireChange): string[] | undefined {
  const mapping = entityMappings.get(entityName(change.e));
  if (mapping === undefined) return undefined;
  const [row] = db.exec(`SELECT * FROM ${mapping.table} WHERE uuid = ?`, object);
  if (row === undefined) return undefined;
  return propertyDifferences(db, mapping, row, object, change).map((difference) => difference.key);
}

function propertyDifferences(
  db: SqlDatabase,
  mapping: EntityMapping,
  row: SqlRow,
  object: string,
  change: WireChange,
): { readonly key: string; readonly column: string | undefined }[] {
  const found: { key: string; column: string | undefined }[] = [];
  for (const [key, value] of Object.entries(change.p)) {
    if (key === mapping.tags?.key) {
      if (!sameTags(db, mapping, object, value)) found.push({ key, column: "tags" });
      continue;
    }
    const column = mapping.columns.find((candidate) => candidate.key === key);
    if (column === undefined) {
      found.push({ key, column: undefined });
      continue;
    }
    const expected = column.codec === "note" ? noteText(value) : decoded(column.codec, value);
    if (expected === undefined || !sameValue(row, column.column, expected)) {
      found.push({ key, column: column.column });
    }
  }
  return found;
}

function decoded(codec: Parameters<typeof decodeColumn>[0], value: unknown): SqlValue | undefined {
  const result = decodeColumn(codec, value);
  return result.ok ? result.value : undefined;
}

function noteText(value: unknown): string | null | undefined {
  const change = readNoteChange(value);
  return change.kind === "set" ? change.text : undefined;
}

function sameValue(row: SqlRow, column: string, expected: SqlValue): boolean {
  return (row[column] ?? null) === expected;
}

function sameTags(
  db: SqlDatabase,
  mapping: EntityMapping,
  object: string,
  value: unknown,
): boolean {
  const link = mapping.tags;
  const wanted = readIdList(value ?? []);
  if (link === undefined || wanted === undefined) return false;
  const stored = db
    .exec(`SELECT tags FROM ${link.table} WHERE ${quoteIdentifier(link.owner)} = ?`, object)
    .map((row) => textColumn(row, "tags"));
  return (
    stored.length === new Set(wanted).size &&
    stored.every((id) => id !== null && wanted.includes(id))
  );
}
