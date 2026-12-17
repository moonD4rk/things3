import { mkdirSync, mkdtempDisposableSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  DatabaseNotFoundError,
  DatabaseVersionError,
  findDatabase,
  openAppDatabase,
} from "./database.ts";
import { fixturePath } from "./fixture.ts";
import { NodeSqlDatabase } from "./sqlite.ts";

const folder = mkdtempDisposableSync(join(tmpdir(), "things3-database-"));
const root = folder.path;
const container = "Library/Group Containers/JLMPQHK86H.com.culturedcode.ThingsMac";
const databaseFile = "Things Database.thingsdatabase/main.sqlite";

function place(home: string, path: string): string {
  const full = join(home, path);
  mkdirSync(join(full, ".."), { recursive: true });
  writeFileSync(full, "");
  return full;
}

function homeNamed(name: string): string {
  const home = join(root, name);
  mkdirSync(home, { recursive: true });
  return home;
}

function databaseWithVersion(name: string, value: string): string {
  const path = join(root, `${name}.sqlite`);
  using db = new NodeSqlDatabase(path);
  db.exec("CREATE TABLE Meta (key TEXT PRIMARY KEY, value TEXT)");
  db.exec("INSERT INTO Meta (key, value) VALUES ('databaseVersion', ?)", value);
  return path;
}

afterAll(() => {
  folder.remove();
});

describe("findDatabase", () => {
  it("takes an explicit path over THINGSDB", () => {
    expect(findDatabase({ path: fixturePath, environment: "/elsewhere", home: root })).toBe(
      fixturePath,
    );
  });

  it("takes THINGSDB when no path is given, and expands the home directory", () => {
    const home = homeNamed("tilde");
    const path = place(home, "db.sqlite");
    expect(findDatabase({ environment: "~/db.sqlite", home })).toBe(path);
  });

  it("refuses a given path that does not exist, naming it", () => {
    expect(() => findDatabase({ path: "/nonexistent/main.sqlite", home: root })).toThrow(
      new DatabaseNotFoundError("/nonexistent/main.sqlite"),
    );
  });

  it("finds the database in the app's ThingsData folder", () => {
    const home = homeNamed("current");
    const path = place(home, join(container, "ThingsData-ABCDE", databaseFile));
    place(home, join(container, databaseFile));
    expect(findDatabase({ home })).toBe(path);
  });

  it("falls back to where Things 3.15 and earlier kept it", () => {
    const home = homeNamed("legacy");
    const path = place(home, join(container, databaseFile));
    expect(findDatabase({ home })).toBe(path);
  });

  it("reports when there is no database anywhere", () => {
    expect(() => findDatabase({ home: homeNamed("empty") })).toThrow(new DatabaseNotFoundError());
  });
});

describe("openAppDatabase", () => {
  it("opens a database of a supported version read-only", () => {
    using db = openAppDatabase(fixturePath);
    expect(() => db.exec("DELETE FROM TMTask")).toThrow(/readonly/u);
  });

  it("accepts the version as a plain number", () => {
    using db = openAppDatabase(databaseWithVersion("plain", "22"));
    expect(db.exec("SELECT COUNT(*) AS count FROM Meta")).toEqual([{ count: 1 }]);
  });

  it.each([
    ["old", "<plist><integer>21</integer></plist>", "21"],
    ["unreadable", "<plist><string>x</string></plist>", "unknown"],
  ])("refuses a %s version", (name, value, found) => {
    expect(() => openAppDatabase(databaseWithVersion(name, value))).toThrow(
      new DatabaseVersionError(found),
    );
  });
});
