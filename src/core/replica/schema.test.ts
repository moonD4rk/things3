import { describe, expect, it } from "vitest";
import { NodeSqlDatabase } from "../../runtime/node/sqlite.ts";
import { requiredText } from "../sql.ts";
import type { SqlDatabase } from "../sql.ts";
import { fixtureCopy, fixturePath } from "../../runtime/node/fixture.ts";
import { entityMappings } from "./mapping.ts";
import { appTables, ensureReplicaSchema } from "./schema.ts";

function columns(db: SqlDatabase, table: string): Map<string, string> {
  return new Map(
    db
      .exec(`SELECT name, type FROM pragma_table_xinfo('${table}')`)
      .map((row) => [requiredText(row, "name"), requiredText(row, "type")]),
  );
}

describe("replica schema", () => {
  it("names and types every column as the Things app's own database does", () => {
    using app = new NodeSqlDatabase(fixturePath, { readOnly: true });
    using replica = new NodeSqlDatabase(":memory:");
    ensureReplicaSchema(replica);
    for (const table of appTables) {
      const appColumns = columns(app, table);
      for (const [name, type] of columns(replica, table)) {
        expect(appColumns.get(name), `${table}.${name}`).toBe(type);
      }
    }
  });

  it("has a column for every mapped wire key", () => {
    using replica = new NodeSqlDatabase(":memory:");
    ensureReplicaSchema(replica);
    const mappings = [...entityMappings.values()];
    for (const mapping of mappings) {
      const table = columns(replica, mapping.table);
      for (const column of mapping.columns) {
        expect(table.has(column.column), column.column).toBe(true);
      }
    }
    const links = mappings.flatMap((mapping) => (mapping.tags === undefined ? [] : [mapping.tags]));
    expect(links.map((link) => link.table)).toEqual(["TMTaskTag", "TMAreaTag"]);
    for (const link of links) expect(columns(replica, link.table).has(link.owner)).toBe(true);
  });

  it("refuses to turn the app's own database into a replica", () => {
    using copy = fixtureCopy();
    expect(() => {
      ensureReplicaSchema(copy.db);
    }).toThrow("this is the Things app's database, not a replica");
    expect(copy.db.exec("SELECT name FROM sqlite_master WHERE name = 'sync_state'")).toEqual([]);
  });

  it("keeps a replica whose sync tables it made", () => {
    using replica = new NodeSqlDatabase(":memory:");
    ensureReplicaSchema(replica);
    replica.exec("INSERT INTO TMTask (uuid, title) VALUES ('T1', 'Plan')");
    replica.exec(
      "INSERT INTO raw_pages (start_index, part, end_index, text) VALUES (0, 0, 1, '{}')",
    );
    ensureReplicaSchema(replica);
    expect(replica.exec("SELECT title FROM TMTask")).toEqual([{ title: "Plan" }]);
    expect(replica.exec("SELECT end_index FROM raw_pages")).toEqual([{ end_index: 1 }]);
  });

  it.for([
    "ALTER TABLE sync_state DROP COLUMN account_digest",
    "ALTER TABLE sync_state ADD COLUMN device TEXT",
    "ALTER TABLE raw_pages ADD COLUMN size INTEGER",
  ])("empties a replica whose sync tables another version shaped: %s", (alter) => {
    using replica = new NodeSqlDatabase(":memory:");
    ensureReplicaSchema(replica);
    replica.exec("INSERT INTO TMTask (uuid, title) VALUES ('T1', 'Plan')");
    replica.exec(
      "INSERT INTO raw_pages (start_index, part, end_index, text) VALUES (0, 0, 1, '{}')",
    );
    replica.exec("INSERT INTO sync_issues (commit_index, object, problem) VALUES (0, 'T1', 'x')");
    replica.exec(alter);
    ensureReplicaSchema(replica);
    for (const table of ["TMTask", "raw_pages", "sync_issues", "sync_state"]) {
      expect(replica.exec(`SELECT * FROM ${table}`), table).toEqual([]);
    }
    expect([...columns(replica, "sync_state").keys()]).toContain("account_digest");
    expect([...columns(replica, "sync_state").keys()]).not.toContain("device");
    expect([...columns(replica, "raw_pages").keys()]).not.toContain("size");
  });
});
