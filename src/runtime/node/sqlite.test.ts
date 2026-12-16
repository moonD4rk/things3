import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { NodeSqlDatabase } from "./sqlite.ts";

let db: NodeSqlDatabase;

beforeEach(() => {
  db = new NodeSqlDatabase(":memory:");
  db.exec("CREATE TABLE t (id INTEGER PRIMARY KEY, name TEXT, data BLOB)");
});

afterEach(() => {
  db.close();
});

describe("NodeSqlDatabase", () => {
  it("counts rows written by writes only", () => {
    db.exec("INSERT INTO t (name) VALUES (?), (?)", "a", "b");
    db.exec("CREATE TABLE IF NOT EXISTS t (id INTEGER PRIMARY KEY)");
    db.exec("SELECT * FROM t");
    expect(db.exec("UPDATE t SET name = 'c' RETURNING id")).toHaveLength(2);
    expect(db.rowsWritten).toBe(4);
  });

  it("returns integers as numbers and blobs as bytes", () => {
    db.exec("INSERT INTO t (id, name, data) VALUES (?, ?, ?)", 7, null, new Uint8Array([1, 2]));
    expect(db.exec("SELECT id, name, data FROM t")).toEqual([
      { id: 7, name: null, data: new Uint8Array([1, 2]) },
    ]);
  });

  it("rolls back a nested transaction without losing the outer one", () => {
    db.transaction(() => {
      db.exec("INSERT INTO t (name) VALUES ('outer')");
      expect(() =>
        db.transaction(() => {
          db.exec("INSERT INTO t (name) VALUES ('inner')");
          throw new Error("inner fails");
        }),
      ).toThrow("inner fails");
    });
    expect(db.exec("SELECT name FROM t")).toEqual([{ name: "outer" }]);
    expect(() =>
      db.transaction(() => {
        db.exec("INSERT INTO t (name) VALUES ('lost')");
        throw new Error("outer fails");
      }),
    ).toThrow("outer fails");
    expect(db.exec("SELECT name FROM t")).toEqual([{ name: "outer" }]);
  });
});
