import type { SqlDatabase, SqlRow, SqlValue } from "../../core/sql.ts";

/** A SqlDatabase over a Durable Object's SQLite storage. */
export class DurableObjectSqlDatabase implements SqlDatabase {
  readonly #storage: DurableObjectStorage;
  /** Rows read so far, as the platform bills them, for measuring a sync. */
  rowsRead = 0;
  /** Rows written so far, as the platform bills them. */
  rowsWritten = 0;

  constructor(storage: DurableObjectStorage) {
    this.#storage = storage;
  }

  exec(sql: string, ...params: SqlValue[]): SqlRow[] {
    const cursor = this.#storage.sql.exec(sql, ...params.map(toBinding));
    const rows = cursor.toArray().map(fromStorage);
    this.rowsRead += cursor.rowsRead;
    this.rowsWritten += cursor.rowsWritten;
    return rows;
  }

  transaction<T>(body: () => T): T {
    return this.#storage.transactionSync(body);
  }
}

function toBinding(value: SqlValue): string | number | ArrayBuffer | null {
  if (!(value instanceof Uint8Array)) return value;
  return value.slice().buffer;
}

function fromStorage(row: Record<string, SqlStorageValue>): SqlRow {
  const converted: Record<string, SqlValue> = {};
  for (const [column, value] of Object.entries(row)) {
    converted[column] = value instanceof ArrayBuffer ? new Uint8Array(value) : value;
  }
  return converted;
}
