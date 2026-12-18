/** SqlValue is a value SQLite stores or binds: integers and reals are numbers, blobs are bytes. */
export type SqlValue = string | number | Uint8Array | null;

/** SqlRow is one result row keyed by column name. */
export type SqlRow = Readonly<Record<string, SqlValue>>;

/** SqlDatabase is the synchronous SQLite contract a runtime provides: Durable Object storage, or a file. */
export interface SqlDatabase {
  /** exec runs one statement with bound parameters and returns the rows it yields, if any. */
  exec(sql: string, ...params: SqlValue[]): SqlRow[];
  /** transaction runs body so that every statement in it commits together or not at all. */
  transaction<T>(body: () => T): T;
}

/** textColumn reads a text column, or null when it is NULL or not text. */
export function textColumn(row: SqlRow, column: string): string | null {
  const value = row[column];
  return typeof value === "string" ? value : null;
}

/** numberColumn reads a numeric column, or null when it is NULL or not a number. */
export function numberColumn(row: SqlRow, column: string): number | null {
  const value = row[column];
  return typeof value === "number" ? value : null;
}

/** quoteIdentifier quotes a table or column name, since the Things schema uses keywords like "index". */
export function quoteIdentifier(name: string): string {
  return `"${name.replaceAll('"', '""')}"`;
}
