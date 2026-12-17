import { existsSync, globSync } from "node:fs";
import { join } from "node:path";
import { textColumn } from "../../core/sql.ts";
import type { SqlDatabase } from "../../core/sql.ts";
import { NodeSqlDatabase } from "./sqlite.ts";

const container = "Library/Group Containers/JLMPQHK86H.com.culturedcode.ThingsMac";
const databaseFile = "Things Database.thingsdatabase/main.sqlite";
// Version 21 and older predate the schema the read model speaks.
const newestUnsupportedVersion = 21;

/** DatabaseNotFoundError says no Things database is where it was looked for. */
export class DatabaseNotFoundError extends Error {
  constructor(path?: string) {
    super(
      path === undefined ? "things3: database not found" : `things3: database not found: ${path}`,
    );
  }
}

/** DatabaseVersionError says the database is older than the schema the read model speaks. */
export class DatabaseVersionError extends Error {
  constructor(found: string) {
    super(
      `things3: database version ${found} is not supported (version ${newestUnsupportedVersion + 1} or newer is required)`,
    );
  }
}

/** DatabaseSearch says where to look for the app's database. */
export interface DatabaseSearch {
  /** path is given on the command line and wins over everything else. */
  readonly path?: string | undefined;
  /** environment is the THINGSDB variable. */
  readonly environment?: string | undefined;
  readonly home: string;
}

/** findDatabase locates the app's database: an explicit path, then THINGSDB, then the app's container. */
export function findDatabase(search: DatabaseSearch): string {
  const given = nonEmpty(search.path) ?? nonEmpty(search.environment);
  if (given !== undefined) {
    const path = expandHome(given, search.home);
    if (!existsSync(path)) throw new DatabaseNotFoundError(path);
    return path;
  }
  // Things 3.15.16 and later keep the database in a ThingsData-* folder; earlier versions did not.
  const [current] = globSync(join(search.home, container, "ThingsData-*", databaseFile)).toSorted();
  if (current !== undefined) return current;
  const legacy = join(search.home, container, databaseFile);
  if (existsSync(legacy)) return legacy;
  throw new DatabaseNotFoundError();
}

/** openAppDatabase opens the app's database read-only, once its version shows a schema the read model speaks. */
export function openAppDatabase(path: string): NodeSqlDatabase {
  const db = new NodeSqlDatabase(path, { readOnly: true });
  try {
    checkVersion(db);
  } catch (error) {
    db.close();
    throw error;
  }
  return db;
}

function checkVersion(db: SqlDatabase): void {
  const [row] = db.exec("SELECT value FROM Meta WHERE key = 'databaseVersion'");
  const value = row === undefined ? null : textColumn(row, "value");
  const found = value === null ? undefined : /^\s*(\d+)\s*$|<integer>(\d+)<\/integer>/u.exec(value);
  const version = found?.[1] ?? found?.[2];
  if (version === undefined) throw new DatabaseVersionError("unknown");
  if (Number(version) <= newestUnsupportedVersion) throw new DatabaseVersionError(version);
}

function expandHome(path: string, home: string): string {
  if (path === "~") return home;
  return path.startsWith("~/") ? join(home, path.slice(2)) : path;
}

function nonEmpty(value: string | undefined): string | undefined {
  return value === undefined || value === "" ? undefined : value;
}
