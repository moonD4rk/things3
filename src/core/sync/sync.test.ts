import * as fc from "fast-check";
import { describe, expect, it, onTestFinished } from "vitest";
import { NodeSqlDatabase } from "../../runtime/node/sqlite.ts";
import { ThingsCloudClient } from "../cloud/client.ts";
import { CloudAuthError, CloudHttpError } from "../cloud/errors.ts";
import type { CommitBody, WireChange } from "../cloud/wire.ts";
import type { Logger } from "../logger.ts";
import { replicaVersion } from "../replica/schema.ts";
import type { SqlDatabase, SqlRow, SqlValue } from "../sql.ts";
import { create, delta, FakeThingsCloud, fullText, modify, remove } from "../testing/fake-cloud.ts";
import { readSyncState, writeSyncState } from "./store.ts";
import type { SyncState } from "./store.ts";
import { syncReplica } from "./sync.ts";
import type { SyncOptions, SyncReport } from "./sync.ts";

function memory(): NodeSqlDatabase {
  const db = new NodeSqlDatabase(":memory:");
  onTestFinished(() => {
    db.close();
  });
  return db;
}

interface Harness {
  readonly cloud: FakeThingsCloud;
  readonly db: SqlDatabase;
  readonly warnings: string[];
  now: number;
  sync(options?: SyncOptions): Promise<SyncReport>;
}

function harness(db: SqlDatabase = memory(), cloud = new FakeThingsCloud()): Harness {
  const warnings: string[] = [];
  const logger: Logger = { info: () => undefined, warn: (message) => warnings.push(message) };
  const state: Harness = {
    cloud,
    db,
    warnings,
    now: 1_000_000,
    sync: (options) =>
      syncReplica(
        {
          db,
          client: new ThingsCloudClient({ fetch: cloud.fetch, appInstanceId: "test" }),
          credentials: () => ({ email: cloud.email, password: cloud.password }),
          clock: { now: () => state.now },
          logger,
        },
        options,
      ),
  };
  return state;
}

function titles(db: SqlDatabase): string[] {
  return db.exec("SELECT title FROM TMTask ORDER BY title").map((row) => String(row["title"]));
}

function dump(db: SqlDatabase): Record<string, SqlRow[]> {
  return {
    TMTask: db.exec("SELECT * FROM TMTask ORDER BY uuid"),
    TMTaskTag: db.exec("SELECT * FROM TMTaskTag ORDER BY tasks, tags"),
    TMChecklistItem: db.exec("SELECT * FROM TMChecklistItem ORDER BY uuid"),
  };
}

const tasks = (...names: string[]): CommitBody[] =>
  names.map((name) => ({ [name]: create("Task7", { tt: name }) }));

describe("syncReplica", () => {
  it("downloads the history again into a replica an older version left", async () => {
    const h = harness();
    h.cloud.append(...tasks("a", "b", "c"));
    await h.sync();
    h.db.exec("ALTER TABLE sync_state DROP COLUMN account_digest");
    h.cloud.requests.length = 0;
    expect(await h.sync()).toMatchObject({ done: true, commits: 3 });
    expect(titles(h.db)).toEqual(["a", "b", "c"]);
    expect(h.cloud.requests).toContain("GET /history/history-key-1/items?start-index=0");
  });

  it("pulls the whole history page by page and stops at the head", async () => {
    const h = harness();
    h.cloud.append(...tasks("a", "b", "c", "d", "e"));
    const report = await h.sync();
    expect(report).toMatchObject({
      done: true,
      pagesFetched: 3,
      commits: 5,
      nextIndex: 5,
      headIndex: 5,
      issues: 0,
    });
    expect(titles(h.db)).toEqual(["a", "b", "c", "d", "e"]);
    expect(h.cloud.requests).toEqual([
      "GET /account/user%40example.com",
      "GET /history/history-key-1/items?start-index=0",
      "GET /history/history-key-1/items?start-index=2",
      "GET /history/history-key-1/items?start-index=4",
    ]);
  });

  it("fetches only new commits afterwards, in a single request when there are none", async () => {
    const h = harness();
    h.cloud.append(...tasks("a"));
    await h.sync();
    h.cloud.requests.length = 0;
    expect(await h.sync()).toMatchObject({ done: true, pagesFetched: 1, commits: 0 });
    expect(h.cloud.requests).toEqual(["GET /history/history-key-1/items?start-index=1"]);
    h.cloud.append(...tasks("b"));
    expect(await h.sync()).toMatchObject({ commits: 1, nextIndex: 2 });
    expect(titles(h.db)).toEqual(["a", "b"]);
  });

  it("skips the request entirely inside the freshness window", async () => {
    const h = harness();
    await h.sync();
    h.cloud.requests.length = 0;
    expect(await h.sync({ freshForMs: 5000 })).toMatchObject({ skipped: true, done: true });
    h.now += 5000;
    expect(await h.sync({ freshForMs: 5000 })).toMatchObject({ skipped: false });
    expect(h.cloud.requests).toHaveLength(1);
  });

  it("stops after maxPages and resumes where it stopped", async () => {
    const h = harness();
    h.cloud.append(...tasks("a", "b", "c", "d", "e"));
    expect(await h.sync({ maxPages: 2 })).toMatchObject({ done: false, nextIndex: 4 });
    expect(await h.sync({ maxPages: 2 })).toMatchObject({ done: true, nextIndex: 5 });
    expect(titles(h.db)).toEqual(["a", "b", "c", "d", "e"]);
  });

  it("rebuilds the replica when the account's history is replaced", async () => {
    const h = harness();
    h.cloud.append(...tasks("old1", "old2", "old3"));
    await h.sync();
    h.cloud.replaceHistory(...tasks("new"));
    expect(await h.sync()).toMatchObject({ done: true, reset: true, nextIndex: 1 });
    expect(titles(h.db)).toEqual(["new"]);
    expect(readSyncState(h.db)?.historyKey).toBe("history-key-1-next");
  });

  it("rebuilds the replica for another account's credentials, before any freshness skip", async () => {
    const db = memory();
    const first = harness(db);
    first.cloud.append(...tasks("mine"));
    await first.sync();
    const other = new FakeThingsCloud();
    other.email = "other@example.com";
    other.historyKey = "history-key-2";
    other.append(...tasks("theirs"));
    const second = harness(db, other);
    expect(await second.sync({ freshForMs: 60_000 })).toMatchObject({
      done: true,
      reset: true,
      nextIndex: 1,
    });
    expect(titles(db)).toEqual(["theirs"]);
    expect(readSyncState(db)?.historyKey).toBe("history-key-2");
    expect(second.warnings).toContain("the replica was synced with another account; rebuilding it");
    expect(other.requests[0]).toBe("GET /account/other%40example.com");
    expect(JSON.stringify(db.exec("SELECT * FROM sync_state"))).not.toContain("example.com");
  });

  it("keeps the replica when the account's email changes but its history does not", async () => {
    const h = harness();
    h.cloud.append(...tasks("a"));
    await h.sync();
    h.cloud.email = "renamed@example.com";
    h.cloud.requests.length = 0;
    expect(await h.sync()).toMatchObject({ done: true, reset: false, pagesFetched: 1 });
    expect(titles(h.db)).toEqual(["a"]);
    expect(h.cloud.requests).toEqual([
      "GET /account/renamed%40example.com",
      "GET /history/history-key-1/items?start-index=1",
    ]);
    h.cloud.requests.length = 0;
    await h.sync();
    expect(h.cloud.requests).toEqual(["GET /history/history-key-1/items?start-index=1"]);
  });

  it("leaves the replica as it is when another account's credentials are rejected", async () => {
    const h = harness();
    h.cloud.append(...tasks("a"));
    await h.sync();
    await expect(
      syncReplica({
        db: h.db,
        client: new ThingsCloudClient({ fetch: h.cloud.fetch, appInstanceId: "test" }),
        credentials: () => ({ email: "other@example.com", password: "wrong" }),
        clock: { now: () => h.now },
      }),
    ).rejects.toBeInstanceOf(CloudAuthError);
    expect(titles(h.db)).toEqual(["a"]);
    expect(readSyncState(h.db)?.historyKey).toBe("history-key-1");
  });

  it("rebuilds the replica when its cursor is past the head", async () => {
    const h = harness();
    h.cloud.append(...tasks("a", "b", "c"));
    await h.sync();
    h.cloud.commits.splice(1);
    expect(await h.sync()).toMatchObject({ done: true, reset: true, nextIndex: 1 });
    expect(titles(h.db)).toEqual(["a"]);
  });

  it("surfaces a server failure at a valid cursor instead of resetting", async () => {
    const h = harness();
    h.cloud.append(...tasks("a"));
    await h.sync();
    h.cloud.failures.push(500);
    await expect(h.sync()).rejects.toBeInstanceOf(CloudHttpError);
    expect(titles(h.db)).toEqual(["a"]);
  });

  it("never retries rejected credentials", async () => {
    const cloud = new FakeThingsCloud();
    const h = harness(memory(), cloud);
    await expect(
      syncReplica({
        db: h.db,
        client: new ThingsCloudClient({ fetch: cloud.fetch, appInstanceId: "test" }),
        credentials: () => ({ email: cloud.email, password: "wrong" }),
        clock: { now: () => 0 },
      }),
    ).rejects.toBeInstanceOf(CloudAuthError);
    expect(cloud.requests).toEqual(["GET /account/user%40example.com"]);
  });

  it("refolds the stored pages without downloading them when the replica format changes", async () => {
    const h = harness();
    h.cloud.append(...tasks("a", "b", "c"));
    await h.sync();
    const state = readSyncState(h.db);
    if (state === undefined) throw new Error("no state");
    writeSyncState(h.db, { ...state, replicaVersion: replicaVersion - 1 });
    h.db.exec("DELETE FROM TMTask");
    h.cloud.requests.length = 0;
    expect(await h.sync()).toMatchObject({ done: true, pagesFolded: 2, pagesFetched: 1 });
    expect(titles(h.db)).toEqual(["a", "b", "c"]);
    expect(h.cloud.requests).toEqual(["GET /history/history-key-1/items?start-index=3"]);
  });

  it("warns about a history schema newer than the validated one and keeps reading", async () => {
    const h = harness();
    h.cloud.schema = 302;
    h.cloud.append(...tasks("a"));
    expect(await h.sync()).toMatchObject({ done: true, schemaVersion: 302 });
    expect(h.warnings).toContain("history schema is newer than the validated one; writes stay off");
  });

  it("stores large pages in parts and reassembles them for a refold", async () => {
    const h = harness();
    const note = `${"é".repeat(300_000)}😀${"x".repeat(400_000)}`;
    h.cloud.append({ big: create("Task7", { tt: "big", nt: fullText(note) }) });
    await h.sync();
    expect(h.db.exec("SELECT COUNT(*) AS parts FROM raw_pages")).toEqual([{ parts: 2 }]);
    const state = readSyncState(h.db);
    if (state === undefined) throw new Error("no state");
    writeSyncState(h.db, { ...state, replicaVersion: replicaVersion - 1 });
    await h.sync();
    expect(h.db.exec("SELECT notes FROM TMTask")).toEqual([{ notes: note }]);
  });
});

class FaultyDatabase implements SqlDatabase {
  readonly #inner: SqlDatabase;
  readonly #faults: Set<number>;
  #calls = 0;

  constructor(inner: SqlDatabase, faults: readonly number[]) {
    this.#inner = inner;
    this.#faults = new Set(faults);
  }

  exec(sql: string, ...params: SqlValue[]): SqlRow[] {
    this.#calls += 1;
    if (this.#faults.delete(this.#calls)) throw new Error("injected fault");
    return this.#inner.exec(sql, ...params);
  }

  transaction<T>(body: () => T): T {
    return this.#inner.transaction(body);
  }
}

function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

function bytes(text: string): number {
  return new TextEncoder().encode(text).length;
}

function randomHistory(seed: number, length: number): CommitBody[] {
  const random = seededRandom(seed);
  const notes = new Map<string, string>();
  const history: CommitBody[] = [];
  for (let n = 0; n < length; n += 1) {
    const commit: Record<string, WireChange> = {};
    for (let k = 0; k < 1 + Math.floor(random() * 3); k += 1) {
      const id = `T${Math.floor(random() * 4)}`;
      if (id in commit) continue;
      const text = notes.get(id);
      if (text === undefined) {
        notes.set(id, "début");
        commit[id] = create("Task7", {
          tt: `${id}-${n}`,
          nt: fullText("début"),
          tg: [`G${n % 3}`],
        });
      } else if (random() < 0.15) {
        notes.delete(id);
        commit[id] = remove("Task7");
      } else {
        const piece = ` ✓${n}`;
        notes.set(id, text + piece);
        commit[id] = modify("Task7", { nt: delta(bytes(text), 0, piece), ix: n, tg: [`G${k}`] });
      }
    }
    if (random() < 0.3) commit[`C${n}`] = create("ChecklistItem3", { tt: `item ${n}`, ts: ["T0"] });
    history.push(commit);
  }
  return history;
}

interface FaultyRun {
  readonly replica: Record<string, SqlRow[]>;
  readonly interruptions: readonly SyncState[];
}

async function syncWithFaults(
  history: readonly CommitBody[],
  pageSize: number,
  faults: readonly number[],
  httpFaults: readonly number[],
): Promise<FaultyRun> {
  const inner = memory();
  const cloud = new FakeThingsCloud();
  cloud.pageSize = pageSize;
  cloud.append(...history);
  const h = harness(new FaultyDatabase(inner, faults), cloud);
  const httpFaultAt = new Set(httpFaults);
  const interruptions: SyncState[] = [];
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (httpFaultAt.delete(attempt)) cloud.failures.push(500);
    try {
      const report = await h.sync({ maxPages: 3 });
      if (report.done) return { replica: dump(inner), interruptions };
    } catch {
      const created =
        inner.exec("SELECT 1 FROM sqlite_master WHERE name = 'sync_state'").length > 0;
      const state = created ? readSyncState(inner) : undefined;
      if (state !== undefined) interruptions.push(state);
    }
  }
  throw new Error("sync never finished");
}

describe("syncReplica under interruption", () => {
  it("resumes after the last whole page, never applies a page twice, and ends equal to a clean sync", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer(),
        fc.integer({ min: 1, max: 24 }),
        fc.integer({ min: 1, max: 4 }),
        fc.uniqueArray(fc.integer({ min: 1, max: 400 }), { maxLength: 8 }),
        fc.uniqueArray(fc.integer({ min: 0, max: 20 }), { maxLength: 3 }),
        async (seed, length, pageSize, faults, httpFaults) => {
          const history = randomHistory(seed, length);
          const clean = await syncWithFaults(history, pageSize, [], []);
          const interrupted = await syncWithFaults(history, pageSize, faults, httpFaults);
          expect(interrupted.replica).toEqual(clean.replica);
          for (const state of interrupted.interruptions) {
            expect(state.foldedIndex).toBe(state.nextIndex);
            expect(state.nextIndex % pageSize === 0 || state.nextIndex === history.length).toBe(
              true,
            );
          }
        },
      ),
      { numRuns: 150 },
    );
  });
});
