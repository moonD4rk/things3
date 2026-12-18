import { DatabaseSync } from "node:sqlite";
import type { SQLOutputValue } from "node:sqlite";
import type { SqlDatabase, SqlRow, SqlValue } from "../../core/sql.ts";

/** Configures a NodeSqlDatabase. */
export interface NodeSqlDatabaseOptions {
  readonly readOnly?: boolean;
}

/** A SqlDatabase over a SQLite file, through Node's built-in driver; disposing it closes the file. */
export class NodeSqlDatabase implements SqlDatabase, Disposable {
  readonly #db: DatabaseSync;
  #depth = 0;
  /** Counts rows changed by statements, for measuring what a sync writes. */
  rowsWritten = 0;

  constructor(path: string, options: NodeSqlDatabaseOptions = {}) {
    this.#db = new DatabaseSync(path, { readOnly: options.readOnly ?? false });
  }

  exec(sql: string, ...params: SqlValue[]): SqlRow[] {
    const statement = this.#db.prepare(sql);
    // SQLite reports the last write's change count for any statement, so only writes are counted.
    const writes = /^\s*(insert|update|delete|replace)\b/iu.test(sql);
    if (statement.columns().length === 0) {
      const { changes } = statement.run(...params);
      if (writes) this.rowsWritten += Number(changes);
      return [];
    }
    const rows = statement.all(...params).map(fromNode);
    if (writes) this.rowsWritten += rows.length;
    return rows;
  }

  transaction<T>(body: () => T): T {
    const savepoint = `level_${this.#depth}`;
    this.#db.exec(this.#depth === 0 ? "BEGIN IMMEDIATE" : `SAVEPOINT ${savepoint}`);
    this.#depth += 1;
    try {
      const result = body();
      this.#db.exec(this.#depth === 1 ? "COMMIT" : `RELEASE ${savepoint}`);
      return result;
    } catch (error) {
      this.#db.exec(
        this.#depth === 1 ? "ROLLBACK" : `ROLLBACK TO ${savepoint}; RELEASE ${savepoint}`,
      );
      throw error;
    } finally {
      this.#depth -= 1;
    }
  }

  close(): void {
    this.#db.close();
  }

  [Symbol.dispose](): void {
    this.close();
  }
}

function fromNode(row: Record<string, SQLOutputValue>): SqlRow {
  const converted: Record<string, SqlValue> = {};
  for (const [column, value] of Object.entries(row)) {
    converted[column] = typeof value === "bigint" ? Number(value) : value;
  }
  return converted;
}
