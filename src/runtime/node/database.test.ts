import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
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

const root = mkdtempSync(join(tmpdir(), "things3-database-"));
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
  const db = new NodeSqlDatabase(path);
  db.exec("CREATE TABLE Meta (key TEXT PRIMARY KEY, value TEXT)");
  db.exec("INSERT INTO Meta (key, value) VALUES ('databaseVersion', ?)", value);
  db.close();
  return path;
}

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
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
    const db = openAppDatabase(fixturePath);
    expect(() => db.exec("DELETE FROM TMTask")).toThrow(/readonly/u);
    db.close();
  });

  it("accepts the version as a plain number", () => {
    const db = openAppDatabase(databaseWithVersion("plain", "22"));
    expect(db.exec("SELECT COUNT(*) AS count FROM Meta")).toEqual([{ count: 1 }]);
    db.close();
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
