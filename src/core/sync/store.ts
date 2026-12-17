import { numberColumn, textColumn } from "../sql.ts";
import type { SqlDatabase } from "../sql.ts";
import type { FoldIssue } from "./fold.ts";

/** SyncState is the replica's cursor into the history, stored in `sync_state`. */
export interface SyncState {
  readonly historyKey: string;
  /** accountDigest identifies the account the replica was synced with, without holding its email. */
  readonly accountDigest: string;
  /** nextIndex is the start index of the next page to fetch. */
  readonly nextIndex: number;
  /** foldedIndex is where folding stopped; below nextIndex it means raw pages wait to be folded. */
  readonly foldedIndex: number;
  readonly headIndex: number;
  readonly schemaVersion: number | null;
  readonly replicaVersion: number;
  /** syncedAt is when a sync last reached the head, in milliseconds since the epoch. */
  readonly syncedAt: number | null;
}

/** RawPage is a fetched page as received, covering commits from its start index up to endIndex. */
export interface RawPage {
  readonly endIndex: number;
  readonly text: string;
}

/** readSyncState loads the cursor, or returns undefined before the first sync. */
export function readSyncState(db: SqlDatabase): SyncState | undefined {
  const [row] = db.exec("SELECT * FROM sync_state WHERE id = 1");
  if (row === undefined) return undefined;
  return {
    historyKey: textColumn(row, "history_key") ?? "",
    accountDigest: textColumn(row, "account_digest") ?? "",
    nextIndex: numberColumn(row, "next_index") ?? 0,
    foldedIndex: numberColumn(row, "folded_index") ?? 0,
    headIndex: numberColumn(row, "head_index") ?? 0,
    schemaVersion: numberColumn(row, "schema_version"),
    replicaVersion: numberColumn(row, "replica_version") ?? 0,
    syncedAt: numberColumn(row, "synced_at"),
  };
}

/** writeSyncState stores the cursor. */
export function writeSyncState(db: SqlDatabase, state: SyncState): void {
  db.exec(
    `INSERT OR REPLACE INTO sync_state
      (id, history_key, account_digest, next_index, folded_index, head_index, schema_version, replica_version,
        synced_at)
      VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?)`,
    state.historyKey,
    state.accountDigest,
    state.nextIndex,
    state.foldedIndex,
    state.headIndex,
    state.schemaVersion,
    state.replicaVersion,
    state.syncedAt,
  );
}

const partLength = 500_000;

/** storeRawPage keeps a page's response text, split so no row nears the 2 MB Durable Object limit. */
export function storeRawPage(
  db: SqlDatabase,
  startIndex: number,
  endIndex: number,
  text: string,
): void {
  db.exec("DELETE FROM raw_pages WHERE start_index = ?", startIndex);
  let offset = 0;
  let part = 0;
  do {
    let end = Math.min(offset + partLength, text.length);
    if (end < text.length && isHighSurrogate(text.charCodeAt(end - 1))) end -= 1;
    db.exec(
      "INSERT INTO raw_pages (start_index, part, end_index, text) VALUES (?, ?, ?, ?)",
      startIndex,
      part,
      endIndex,
      text.slice(offset, end),
    );
    offset = end;
    part += 1;
  } while (offset < text.length);
}

/** readRawPage reassembles the page that starts at startIndex. */
export function readRawPage(db: SqlDatabase, startIndex: number): RawPage | undefined {
  const rows = db.exec(
    "SELECT end_index, text FROM raw_pages WHERE start_index = ? ORDER BY part",
    startIndex,
  );
  const [first] = rows;
  if (first === undefined) return undefined;
  return {
    endIndex: numberColumn(first, "end_index") ?? startIndex,
    text: rows.map((row) => textColumn(row, "text") ?? "").join(""),
  };
}

/** recordIssues appends fold issues to `sync_issues`. */
export function recordIssues(db: SqlDatabase, issues: readonly FoldIssue[]): void {
  for (const issue of issues) {
    db.exec(
      "INSERT INTO sync_issues (commit_index, object, problem) VALUES (?, ?, ?)",
      issue.commitIndex,
      issue.object,
      issue.problem,
    );
  }
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}
