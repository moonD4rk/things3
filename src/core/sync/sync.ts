import type { Clock } from "../clock.ts";
import type { Credentials, FetchedPage, ThingsCloudClient } from "../cloud/client.ts";
import { CloudHttpError } from "../cloud/errors.ts";
import { parseItemsPage } from "../cloud/wire.ts";
import type { HistoryHead } from "../cloud/wire.ts";
import { silentLogger } from "../logger.ts";
import type { Logger } from "../logger.ts";
import {
  clearReplica,
  dropAppTables,
  ensureReplicaSchema,
  replicaVersion,
} from "../replica/schema.ts";
import type { SqlDatabase } from "../sql.ts";
import { foldPage } from "./fold.ts";
import { readRawPage, readSyncState, recordIssues, storeRawPage, writeSyncState } from "./store.ts";
import type { SyncState } from "./store.ts";

/** validatedSchemaVersion is the newest history schema this replica was checked against. */
export const validatedSchemaVersion = 301;

/** SyncDependencies are what a sync is handed by its runtime. */
export interface SyncDependencies {
  readonly db: SqlDatabase;
  readonly client: ThingsCloudClient;
  readonly credentials: () => Credentials;
  readonly clock: Clock;
  readonly logger?: Logger;
}

/** SyncOptions bound one sync call. */
export interface SyncOptions {
  /** maxPages caps the pages fetched or folded in this call, to stay inside a platform's limits. */
  readonly maxPages?: number;
  /** freshForMs skips the sync when the replica reached the head this recently. */
  readonly freshForMs?: number;
}

/** SyncReport says what one sync call did and whether the replica has reached the head. */
export interface SyncReport {
  readonly done: boolean;
  readonly skipped: boolean;
  readonly reset: boolean;
  readonly pagesFetched: number;
  readonly pagesFolded: number;
  readonly commits: number;
  readonly bytes: number;
  readonly issues: number;
  readonly nextIndex: number;
  readonly headIndex: number;
  readonly schemaVersion: number | null;
}

/**
 * syncReplica brings the replica toward the head of the account's history: it first folds raw pages
 * that are stored but not folded, then fetches new pages from the cursor. Each page is stored, folded,
 * and the cursor advanced in one transaction, so an interrupted sync resumes after the last whole page.
 */
export async function syncReplica(
  deps: SyncDependencies,
  options: SyncOptions = {},
): Promise<SyncReport> {
  const { db, client, clock } = deps;
  const logger = deps.logger ?? silentLogger;
  ensureReplicaSchema(db);

  const digest = await digestOf(deps.credentials());
  let state = readSyncState(db);
  let reset = false;
  if (state === undefined || state.accountDigest !== digest) {
    const bound = await bindAccount(deps, state, digest, logger);
    reset = state !== undefined && bound.historyKey !== state.historyKey;
    state = bound;
  }
  if (isFresh(state, clock.now(), options.freshForMs)) {
    return report(state, { done: true, skipped: true });
  }
  if (state.replicaVersion !== replicaVersion) {
    const refold: SyncState = { ...state, foldedIndex: 0, replicaVersion };
    db.transaction(() => {
      dropAppTables(db);
      writeSyncState(db, refold);
    });
    state = refold;
    logger.info("replica format changed; refolding the stored history");
  }

  const tally = { pagesFetched: 0, pagesFolded: 0, commits: 0, bytes: 0, issues: 0, reset };
  let budget = options.maxPages ?? Number.POSITIVE_INFINITY;

  while (budget > 0 && state.foldedIndex < state.nextIndex) {
    const raw = readRawPage(db, state.foldedIndex);
    if (raw === undefined) {
      const refetch: SyncState = { ...state, nextIndex: state.foldedIndex };
      db.transaction(() => {
        writeSyncState(db, refetch);
      });
      state = refetch;
      logger.warn("a stored page is missing; fetching it again", { index: refetch.nextIndex });
      break;
    }
    const startIndex = state.foldedIndex;
    const page = parseItemsPage(JSON.parse(raw.text));
    const next: SyncState = { ...state, foldedIndex: raw.endIndex };
    const folded = db.transaction(() => {
      const result = foldPage(db, page.commits, startIndex);
      recordIssues(db, result.issues);
      writeSyncState(db, next);
      return result;
    });
    state = next;
    budget -= 1;
    tally.pagesFolded += 1;
    tally.commits += folded.commits;
    tally.issues += folded.issues.length;
  }

  let done = false;
  let recovered = false;
  while (budget > 0 && state.foldedIndex >= state.nextIndex) {
    let fetched: FetchedPage;
    try {
      fetched = await client.items(state.historyKey, state.nextIndex);
    } catch (error) {
      if (recovered) throw error;
      recovered = true;
      budget -= 1;
      state = await recoverCursor(deps, state, error, logger);
      tally.reset = true;
      continue;
    }
    budget -= 1;
    tally.pagesFetched += 1;
    tally.bytes += fetched.text.length;
    const { page, text } = fetched;
    if (page.schema > validatedSchemaVersion) {
      logger.warn("history schema is newer than the validated one; writes stay off", {
        schema: page.schema,
      });
    }
    if (page.commits.length === 0) {
      const head: SyncState = {
        ...state,
        headIndex: page.currentItemIndex,
        schemaVersion: page.schema,
      };
      db.transaction(() => {
        writeSyncState(db, head);
      });
      state = head;
      done = true;
      break;
    }
    const startIndex = state.nextIndex;
    const endIndex = startIndex + page.commits.length;
    const next: SyncState = {
      ...state,
      nextIndex: endIndex,
      foldedIndex: endIndex,
      headIndex: Math.max(page.currentItemIndex, endIndex),
      schemaVersion: page.schema,
    };
    const folded = db.transaction(() => {
      storeRawPage(db, startIndex, endIndex, text);
      const result = foldPage(db, page.commits, startIndex);
      recordIssues(db, result.issues);
      writeSyncState(db, next);
      return result;
    });
    state = next;
    tally.pagesFolded += 1;
    tally.commits += folded.commits;
    tally.issues += folded.issues.length;
    if (endIndex >= page.currentItemIndex) {
      done = true;
      break;
    }
  }

  if (done) {
    const synced: SyncState = { ...state, syncedAt: clock.now() };
    db.transaction(() => {
      writeSyncState(db, synced);
    });
    state = synced;
  }
  return { ...report(state, { done, skipped: false }), ...tally };
}

function startState(historyKey: string, accountDigest: string): SyncState {
  return {
    historyKey,
    accountDigest,
    nextIndex: 0,
    foldedIndex: 0,
    headIndex: 0,
    schemaVersion: null,
    replicaVersion,
    syncedAt: null,
  };
}

// The history key alone reads and writes a history, so a replica follows the account its credentials name.
async function bindAccount(
  deps: SyncDependencies,
  state: SyncState | undefined,
  digest: string,
  logger: Logger,
): Promise<SyncState> {
  const account = await deps.client.account(deps.credentials());
  if (state !== undefined && account.historyKey !== state.historyKey) {
    logger.warn("the replica was synced with another account; rebuilding it");
    return rebuild(deps.db, account.historyKey, digest);
  }
  const bound: SyncState =
    state === undefined
      ? startState(account.historyKey, digest)
      : { ...state, accountDigest: digest };
  deps.db.transaction(() => {
    writeSyncState(deps.db, bound);
  });
  return bound;
}

async function digestOf(credentials: Credentials): Promise<string> {
  // A prefix keeps it unlike the plain email hashes that services such as Gravatar publish.
  const text = new TextEncoder().encode(`things3 account ${credentials.email}`);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", text));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function isFresh(state: SyncState, now: number, freshForMs: number | undefined): boolean {
  if (freshForMs === undefined || state.syncedAt === null) return false;
  if (state.foldedIndex < state.nextIndex || state.nextIndex < state.headIndex) return false;
  if (state.replicaVersion !== replicaVersion) return false;
  return now - state.syncedAt < freshForMs;
}

function report(state: SyncState, outcome: { done: boolean; skipped: boolean }): SyncReport {
  return {
    ...outcome,
    reset: false,
    pagesFetched: 0,
    pagesFolded: 0,
    commits: 0,
    bytes: 0,
    issues: 0,
    nextIndex: state.nextIndex,
    headIndex: state.headIndex,
    schemaVersion: state.schemaVersion,
  };
}

const lostCursorStatuses = new Set([400, 404, 410, 500]);
const unknownHistoryStatuses = new Set([400, 404, 410]);

async function recoverCursor(
  deps: SyncDependencies,
  state: SyncState,
  error: unknown,
  logger: Logger,
): Promise<SyncState> {
  if (!(error instanceof CloudHttpError) || !lostCursorStatuses.has(error.status)) throw error;
  let head: HistoryHead | undefined;
  try {
    head = await deps.client.head(state.historyKey);
  } catch (headError) {
    if (!(headError instanceof CloudHttpError) || !unknownHistoryStatuses.has(headError.status)) {
      throw headError;
    }
  }
  if (head === undefined) {
    const account = await deps.client.account(deps.credentials());
    if (account.historyKey === state.historyKey) throw error;
    logger.warn("the account's history was replaced; rebuilding the replica");
    return rebuild(deps.db, account.historyKey, state.accountDigest);
  }
  if (state.nextIndex > head.latestServerIndex) {
    logger.warn("the cursor is past the head of the history; rebuilding the replica", {
      cursor: state.nextIndex,
      head: head.latestServerIndex,
    });
    return rebuild(deps.db, state.historyKey, state.accountDigest);
  }
  throw error;
}

function rebuild(db: SqlDatabase, historyKey: string, accountDigest: string): SyncState {
  const state = startState(historyKey, accountDigest);
  db.transaction(() => {
    clearReplica(db);
    writeSyncState(db, state);
  });
  return state;
}
