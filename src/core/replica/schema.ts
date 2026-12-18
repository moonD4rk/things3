import { textColumn } from "../sql.ts";
import type { SqlDatabase } from "../sql.ts";

/** Changes whenever folding or the app tables change; a mismatch refolds the raw pages. */
export const replicaVersion = 3;

/** The replicated tables, named and typed as in the Things app's own database. */
export const appTables: readonly string[] = [
  "TMTask",
  "TMChecklistItem",
  "TMArea",
  "TMTag",
  "TMTaskTag",
  "TMAreaTag",
];

const appSchema = [
  `CREATE TABLE IF NOT EXISTS TMTask (
    "uuid" TEXT PRIMARY KEY,
    "leavesTombstone" INTEGER,
    "creationDate" REAL,
    "userModificationDate" REAL,
    "type" INTEGER,
    "status" INTEGER,
    "stopDate" REAL,
    "trashed" INTEGER,
    "title" TEXT,
    "notes" TEXT,
    "start" INTEGER,
    "startDate" INTEGER,
    "startBucket" INTEGER,
    "reminderTime" INTEGER,
    "lastReminderInteractionDate" REAL,
    "deadline" INTEGER,
    "deadlineSuppressionDate" INTEGER,
    "t2_deadlineOffset" INTEGER,
    "index" INTEGER,
    "todayIndex" INTEGER,
    "todayIndexReferenceDate" INTEGER,
    "area" TEXT,
    "project" TEXT,
    "heading" TEXT,
    "rt1_repeatingTemplate" TEXT,
    "rt1_recurrenceRule" BLOB,
    "rt1_instanceCreationStartDate" INTEGER,
    "rt1_instanceCreationPaused" INTEGER,
    "rt1_instanceCreationCount" INTEGER,
    "rt1_afterCompletionReferenceDate" INTEGER,
    -- The wire has no key for it: the app keeps a series' next start day in the template's tir, and clears it on pause.
    "rt1_nextInstanceStartDate" INTEGER GENERATED ALWAYS AS
      (CASE WHEN "rt1_recurrenceRule" IS NOT NULL AND coalesce("rt1_instanceCreationPaused", 0) = 0
        THEN "todayIndexReferenceDate" END) VIRTUAL,
    "repeater" BLOB
  )`,
  `CREATE INDEX IF NOT EXISTS index_TMTask_stopDate ON TMTask(stopDate)`,
  `CREATE INDEX IF NOT EXISTS index_TMTask_project ON TMTask(project)`,
  `CREATE INDEX IF NOT EXISTS index_TMTask_heading ON TMTask(heading)`,
  `CREATE INDEX IF NOT EXISTS index_TMTask_area ON TMTask(area)`,
  `CREATE INDEX IF NOT EXISTS index_TMTask_repeatingTemplate ON TMTask(rt1_repeatingTemplate)`,
  `CREATE TABLE IF NOT EXISTS TMChecklistItem (
    "uuid" TEXT PRIMARY KEY,
    "userModificationDate" REAL,
    "creationDate" REAL,
    "title" TEXT,
    "status" INTEGER,
    "stopDate" REAL,
    "index" INTEGER,
    "task" TEXT,
    "leavesTombstone" INTEGER
  )`,
  `CREATE INDEX IF NOT EXISTS index_TMChecklistItem_task ON TMChecklistItem(task)`,
  `CREATE TABLE IF NOT EXISTS TMArea (
    "uuid" TEXT PRIMARY KEY,
    "title" TEXT,
    "visible" INTEGER,
    "index" INTEGER
  )`,
  `CREATE TABLE IF NOT EXISTS TMTag (
    "uuid" TEXT PRIMARY KEY,
    "title" TEXT,
    "shortcut" TEXT,
    "parent" TEXT,
    "index" INTEGER
  )`,
  `CREATE TABLE IF NOT EXISTS TMTaskTag ("tasks" TEXT NOT NULL, "tags" TEXT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS index_TMTaskTag_tasks ON TMTaskTag(tasks)`,
  `CREATE TABLE IF NOT EXISTS TMAreaTag ("areas" TEXT NOT NULL, "tags" TEXT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS index_TMAreaTag_areas ON TMAreaTag(areas)`,
];

const syncSchema: Readonly<Record<string, string>> = {
  sync_state: `CREATE TABLE IF NOT EXISTS sync_state (
    "id" INTEGER PRIMARY KEY CHECK ("id" = 1),
    "history_key" TEXT NOT NULL,
    "account_digest" TEXT NOT NULL,
    "next_index" INTEGER NOT NULL,
    "folded_index" INTEGER NOT NULL,
    "head_index" INTEGER NOT NULL,
    "schema_version" INTEGER,
    "replica_version" INTEGER NOT NULL,
    "synced_at" REAL
  )`,
  raw_pages: `CREATE TABLE IF NOT EXISTS raw_pages (
    "start_index" INTEGER NOT NULL,
    "part" INTEGER NOT NULL,
    "end_index" INTEGER NOT NULL,
    "text" TEXT NOT NULL,
    PRIMARY KEY ("start_index", "part")
  )`,
  sync_issues: `CREATE TABLE IF NOT EXISTS sync_issues (
    "commit_index" INTEGER NOT NULL,
    "object" TEXT NOT NULL,
    "problem" TEXT NOT NULL
  )`,
};

/**
 * Creates whatever replica tables do not exist yet. Nothing migrates a sync table, so a replica whose
 * sync tables another version shaped is emptied, and the next sync downloads the history again.
 */
export function ensureReplicaSchema(db: SqlDatabase): void {
  // The app's own database has a Meta table; a sync into it would overwrite what the app wrote.
  if (db.exec("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'Meta'").length > 0) {
    throw new Error("this is the Things app's database, not a replica");
  }
  db.transaction(() => {
    if (Object.entries(syncSchema).some(([table, statement]) => reshaped(db, table, statement))) {
      dropTables(db);
    }
    for (const statement of [...appSchema, ...Object.values(syncSchema)]) db.exec(statement);
  });
}

/** Removes the folded tables and their issues, keeping the raw pages for a refold. */
export function dropAppTables(db: SqlDatabase): void {
  for (const table of appTables) db.exec(`DROP TABLE IF EXISTS ${table}`);
  db.exec("DELETE FROM sync_issues");
  for (const statement of appSchema) db.exec(statement);
}

/** Forgets the history entirely: tables, raw pages, issues, and the cursor. */
export function clearReplica(db: SqlDatabase): void {
  dropTables(db);
  ensureReplicaSchema(db);
}

function dropTables(db: SqlDatabase): void {
  for (const table of [...appTables, ...Object.keys(syncSchema)]) {
    db.exec(`DROP TABLE IF EXISTS ${table}`);
  }
}

// SQLite keeps the statement that made a table, less IF NOT EXISTS and with every later ALTER written in.
function reshaped(db: SqlDatabase, table: string, statement: string): boolean {
  const [row] = db.exec("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?", table);
  if (row === undefined) return false;
  return spaced(textColumn(row, "sql") ?? "") !== spaced(statement.replace(" IF NOT EXISTS", ""));
}

function spaced(sql: string): string {
  return sql.replaceAll(/\s+/gu, " ").trim();
}
