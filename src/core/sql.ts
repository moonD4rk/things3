/** A value SQLite stores or binds: integers and reals are numbers, blobs are bytes. */
export type SqlValue = string | number | Uint8Array | null;

/** One result row keyed by column name. */
export type SqlRow = Readonly<Record<string, SqlValue>>;

/** The synchronous SQLite contract a runtime provides: Durable Object storage, or a file. */
export interface SqlDatabase {
  /** Runs one statement with bound parameters and returns the rows it yields, if any. */
  exec(sql: string, ...params: SqlValue[]): SqlRow[];
  /** Runs body so that every statement in it commits together or not at all. */
  transaction<T>(body: () => T): T;
}

/** Reads a text column, or null when it is NULL or not text. */
export function textColumn(row: SqlRow, column: string): string | null {
  const value = row[column];
  return typeof value === "string" ? value : null;
}

/** Reads a numeric column, or null when it is NULL or not a number. */
export function numberColumn(row: SqlRow, column: string): number | null {
  const value = row[column];
  return typeof value === "number" ? value : null;
}

/** Reads a text column the query always yields, such as a NOT NULL column; it throws when the value is missing. */
export function requiredText(row: SqlRow | undefined, column: string): string {
  const value = row?.[column];
  if (typeof value !== "string") throw new TypeError(`expected text in column ${column}`);
  return value;
}

/** Reads a numeric column the query always yields, such as a count; it throws when the value is missing. */
export function requiredNumber(row: SqlRow | undefined, column: string): number {
  const value = row?.[column];
  if (typeof value !== "number") throw new TypeError(`expected a number in column ${column}`);
  return value;
}

/** Quotes a table or column name, since the Things schema uses keywords like "index". */
export function quoteIdentifier(name: string): string {
  return `"${name.replaceAll('"', '""')}"`;
}
