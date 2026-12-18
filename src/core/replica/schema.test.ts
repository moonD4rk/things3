import { describe, expect, it } from "vitest";
import { NodeSqlDatabase } from "../../runtime/node/sqlite.ts";
import { textColumn } from "../sql.ts";
import type { SqlDatabase } from "../sql.ts";
import { fixtureCopy, fixturePath } from "../../runtime/node/fixture.ts";
import { entityMappings } from "./mapping.ts";
import { appTables, ensureReplicaSchema } from "./schema.ts";

function columns(db: SqlDatabase, table: string): Map<string, string> {
  return new Map(
    db
      .exec(`SELECT name, type FROM pragma_table_xinfo('${table}')`)
      .map((row) => [textColumn(row, "name") ?? "", textColumn(row, "type") ?? ""]),
  );
}

describe("replica schema", () => {
  it("names and types every column as the Things app's own database does", () => {
    const app = new NodeSqlDatabase(fixturePath, { readOnly: true });
    const replica = new NodeSqlDatabase(":memory:");
    try {
      ensureReplicaSchema(replica);
      for (const table of appTables) {
        const appColumns = columns(app, table);
        for (const [name, type] of columns(replica, table)) {
          expect(appColumns.get(name), `${table}.${name}`).toBe(type);
        }
      }
    } finally {
      app.close();
      replica.close();
    }
  });

  it("has a column for every mapped wire key", () => {
    const replica = new NodeSqlDatabase(":memory:");
    try {
      ensureReplicaSchema(replica);
      const mappings = [...entityMappings.values()];
      for (const mapping of mappings) {
        const table = columns(replica, mapping.table);
        for (const column of mapping.columns)
          expect(table.has(column.column), column.column).toBe(true);
      }
      const links = mappings.flatMap((mapping) =>
        mapping.tags === undefined ? [] : [mapping.tags],
      );
      expect(links.map((link) => link.table)).toEqual(["TMTaskTag", "TMAreaTag"]);
      for (const link of links) expect(columns(replica, link.table).has(link.owner)).toBe(true);
    } finally {
      replica.close();
    }
  });

  it("refuses to turn the app's own database into a replica", () => {
    const copy = fixtureCopy();
    try {
      expect(() => {
        ensureReplicaSchema(copy.db);
      }).toThrow("this is the Things app's database, not a replica");
      expect(copy.db.exec("SELECT name FROM sqlite_master WHERE name = 'sync_state'")).toEqual([]);
    } finally {
      copy.remove();
    }
  });
});
