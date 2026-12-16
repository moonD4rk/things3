import { mkdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { systemClock } from "../src/core/clock.ts";
import { ThingsCloudClient } from "../src/core/cloud/client.ts";
import type { Credentials } from "../src/core/cloud/client.ts";
import { isCanonicalIdentifier } from "../src/core/cloud/identifier.ts";
import { entityName, parseItemsPage } from "../src/core/cloud/wire.ts";
import type { WireItem } from "../src/core/cloud/wire.ts";
import { isRecord } from "../src/core/json.ts";
import { entityMappings, ignoredEntities } from "../src/core/replica/mapping.ts";
import { crc32 } from "../src/core/replica/notes.ts";
import { parsePlist } from "../src/core/replica/plist.ts";
import { appTables } from "../src/core/replica/schema.ts";
import type { SqlRow, SqlValue } from "../src/core/sql.ts";
import { readRawPage } from "../src/core/sync/store.ts";
import { syncReplica } from "../src/core/sync/sync.ts";
import { stderrLogger } from "../src/runtime/node/logger.ts";
import { NodeSqlDatabase } from "../src/runtime/node/sqlite.ts";

const usage = `usage: node scripts/spike.ts <command> [arguments]

  sync <replica> [--pages N] [--latency N]
      Pull the account's history into a replica with GET requests only, then time N no-change syncs.
  histogram <replica>
      Count entity kinds, operations, and property keys across the stored history.
  compare <replica> <things-database> [--show-text]
      List per-column differences between the replica and the Things app's database.
  tapes <replica> <directory> [--scrub-before N]
      Write scrubbed protocol responses for the tests. Titles and notes of commits before N are replaced.

Credentials come from THINGS_EMAIL and THINGS_PASSWORD. Output never contains them or the history key.`;

const appInstanceId = "things3-spike";
const encoder = new TextEncoder();
const decoder = new TextDecoder();

function credentials(): Credentials {
  const email = process.env["THINGS_EMAIL"] ?? "";
  const password = process.env["THINGS_PASSWORD"] ?? "";
  if (email === "" || password === "")
    throw new Error("THINGS_EMAIL and THINGS_PASSWORD must be set");
  return { email, password };
}

function cloudClient(): ThingsCloudClient {
  return new ThingsCloudClient({ fetch: (url, init) => fetch(url, init), appInstanceId });
}

function print(value: unknown): void {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

async function sync(path: string, maxPages: number, latencyRuns: number): Promise<void> {
  const db = new NodeSqlDatabase(path);
  try {
    const client = cloudClient();
    const deps = { db, client, credentials, clock: systemClock, logger: stderrLogger };
    const totals = { calls: 0, pagesFetched: 0, pagesFolded: 0, commits: 0, bytes: 0, issues: 0 };
    const started = performance.now();
    const cpu = process.cpuUsage();
    for (;;) {
      const report = await syncReplica(deps, { maxPages });
      totals.calls += 1;
      totals.pagesFetched += report.pagesFetched;
      totals.pagesFolded += report.pagesFolded;
      totals.commits += report.commits;
      totals.bytes += report.bytes;
      totals.issues += report.issues;
      stderrLogger.info("sync step", { nextIndex: report.nextIndex, headIndex: report.headIndex });
      if (report.done) break;
    }
    const used = process.cpuUsage(cpu);
    const wallMs = performance.now() - started;
    const latencies: number[] = [];
    for (let run = 0; run < latencyRuns; run += 1) {
      const begin = performance.now();
      await syncReplica(deps);
      latencies.push(Math.round(performance.now() - begin));
    }
    latencies.sort((a, b) => a - b);
    const rawBytes = db.exec("SELECT COALESCE(SUM(LENGTH(text)), 0) AS bytes FROM raw_pages")[0]?.[
      "bytes"
    ];
    const issues = db.exec(
      "SELECT problem, COUNT(*) AS count FROM sync_issues GROUP BY problem ORDER BY count DESC",
    );
    print({
      ...totals,
      wallMs: Math.round(wallMs),
      cpuMs: Math.round((used.user + used.system) / 1000),
      rowsWritten: db.rowsWritten,
      rawPageBytes: rawBytes,
      replicaFileBytes: statSync(path).size,
      rows: Object.fromEntries(appTables.map((table) => [table, count(db, table)])),
      issueKinds: issues,
      noChangeSyncMs: latencies,
    });
  } finally {
    db.close();
  }
}

function count(db: NodeSqlDatabase, table: string): SqlValue {
  return db.exec(`SELECT COUNT(*) AS count FROM ${table}`)[0]?.["count"] ?? null;
}

function* storedCommits(
  db: NodeSqlDatabase,
): Generator<{ index: number; commit: ReadonlyMap<string, WireItem> }> {
  const starts = db.exec("SELECT DISTINCT start_index FROM raw_pages ORDER BY start_index");
  for (const row of starts) {
    const start = Number(row["start_index"]);
    const raw = readRawPage(db, start);
    if (raw === undefined) continue;
    const page = parseItemsPage(JSON.parse(raw.text));
    for (const [offset, commit] of page.commits.entries()) yield { index: start + offset, commit };
  }
}

function keyStatus(entity: string, key: string): string {
  if (ignoredEntities.includes(entity)) return "ignored entity";
  if (entity === "Tombstone") return key === "dloid" ? "mapped" : "ignored";
  const mapping = entityMappings.get(entity);
  if (mapping === undefined) return "unmapped entity";
  if (mapping.columns.some((column) => column.key === key) || mapping.tags?.key === key)
    return "mapped";
  return mapping.ignored.includes(key) ? "ignored" : "UNMAPPED";
}

function valueType(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return value.length === 0 ? "[]" : `[${valueType(value[0])}]`;
  if (isRecord(value)) {
    const format = value["t"];
    return typeof format === "number" ? `object t=${format}` : "object";
  }
  return typeof value;
}

interface KindTally {
  readonly operations: Map<number, number>;
  readonly keys: Map<string, Map<string, number>>;
}

function newKindTally(): KindTally {
  return { operations: new Map(), keys: new Map() };
}

function histogram(path: string): void {
  const db = new NodeSqlDatabase(path, { readOnly: true });
  try {
    const kinds = new Map<string, KindTally>();
    const identifiers = { canonical: 0, other: 0 };
    let commits = 0;
    let items = 0;
    for (const { commit } of storedCommits(db)) {
      commits += 1;
      for (const [id, item] of commit) {
        items += 1;
        if (isCanonicalIdentifier(id)) identifiers.canonical += 1;
        else identifiers.other += 1;
        const kind = kinds.get(item.kind) ?? newKindTally();
        kinds.set(item.kind, kind);
        kind.operations.set(item.operation, (kind.operations.get(item.operation) ?? 0) + 1);
        for (const [key, value] of Object.entries(item.properties)) {
          const types = kind.keys.get(key) ?? new Map<string, number>();
          kind.keys.set(key, types);
          const type = valueType(value);
          types.set(type, (types.get(type) ?? 0) + 1);
        }
      }
    }
    print({
      commits,
      items,
      identifiers,
      kinds: Object.fromEntries(
        [...kinds].map(([kind, entry]) => [
          kind,
          {
            operations: Object.fromEntries(entry.operations),
            keys: Object.fromEntries(
              [...entry.keys].map(([key, types]) => [
                key,
                `${keyStatus(entityName(kind), key)}: ${[...types].map(([type, n]) => `${type} x${n}`).join(", ")}`,
              ]),
            ),
          },
        ]),
      ),
    });
  } finally {
    db.close();
  }
}

const structuredColumns = new Set(["rt1_recurrenceRule", "repeater"]);
const textColumns = new Set(["title", "notes"]);

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (isRecord(value)) {
    return Object.fromEntries(
      Object.keys(value)
        .toSorted()
        .map((key) => [key, canonical(value[key])]),
    );
  }
  return value;
}

function structured(value: SqlValue): unknown {
  if (value === null) return null;
  const text = value instanceof Uint8Array ? decoder.decode(value) : String(value);
  const trimmed = text.trimStart();
  if (trimmed.startsWith("<")) return canonical(parsePlist(text) ?? { unparsed: text.length });
  if (trimmed.startsWith("{")) return canonical(JSON.parse(text));
  return text;
}

function same(column: string, replica: SqlValue, app: SqlValue): boolean {
  if (structuredColumns.has(column)) {
    return JSON.stringify(structured(replica)) === JSON.stringify(structured(app));
  }
  if (typeof replica === "number" && typeof app === "number") return Math.abs(replica - app) < 1e-6;
  return replica === app;
}

function shown(column: string, value: SqlValue, showText: boolean): unknown {
  if (structuredColumns.has(column)) return structured(value);
  if (typeof value === "string" && textColumns.has(column) && !showText) {
    return { length: value.length, crc: crc32(encoder.encode(value)) };
  }
  return value instanceof Uint8Array ? decoder.decode(value) : value;
}

function byId(rows: SqlRow[]): Map<string, SqlRow> {
  return new Map(rows.map((row) => [String(row["uuid"]), row]));
}

function describeRows(rows: Map<string, SqlRow>, ids: string[]): unknown[] {
  return ids.map((id) => {
    const row = rows.get(id);
    return { uuid: id, type: row?.["type"], trashed: row?.["trashed"], status: row?.["status"] };
  });
}

function compare(replicaPath: string, appPath: string, showText: boolean): void {
  const replica = new NodeSqlDatabase(replicaPath, { readOnly: true });
  const app = new NodeSqlDatabase(appPath, { readOnly: true });
  try {
    const result: Record<string, unknown> = {};
    for (const table of appTables) {
      const columns = replica
        .exec(`SELECT name FROM pragma_table_xinfo('${table}')`)
        .map((row) => String(row["name"]));
      if (!columns.includes("uuid")) {
        const pairs = (db: NodeSqlDatabase): Set<string> =>
          new Set(
            db.exec(`SELECT ${columns.join(", ")} FROM ${table}`).map((row) => JSON.stringify(row)),
          );
        const ours = pairs(replica);
        const theirs = pairs(app);
        result[table] = {
          rows: ours.size,
          onlyInReplica: [...ours].filter((pair) => !theirs.has(pair)),
          onlyInApp: [...theirs].filter((pair) => !ours.has(pair)),
        };
        continue;
      }
      const select = `SELECT ${columns.map((column) => `"${column}"`).join(", ")} FROM ${table}`;
      const ours = byId(replica.exec(select));
      const theirs = byId(app.exec(select));
      const differences = new Map<string, { count: number; examples: unknown[] }>();
      for (const [id, row] of ours) {
        const other = theirs.get(id);
        if (other === undefined) continue;
        for (const column of columns) {
          const mine = row[column] ?? null;
          const real = other[column] ?? null;
          if (same(column, mine, real)) continue;
          const entry = differences.get(column) ?? { count: 0, examples: [] };
          differences.set(column, entry);
          entry.count += 1;
          if (entry.examples.length < 4) {
            entry.examples.push({
              uuid: id,
              replica: shown(column, mine, showText),
              app: shown(column, real, showText),
            });
          }
        }
      }
      result[table] = {
        rows: ours.size,
        appRows: theirs.size,
        onlyInReplica: describeRows(
          ours,
          [...ours.keys()].filter((id) => !theirs.has(id)),
        ),
        onlyInApp: describeRows(
          theirs,
          [...theirs.keys()].filter((id) => !ours.has(id)),
        ),
        differences: Object.fromEntries(differences),
      };
    }
    print(result);
  } finally {
    replica.close();
    app.close();
  }
}

const placeholderNote = { _t: "tx", t: 1, ch: crc32(new Uint8Array()), v: "" };

function scrubCommit(commit: unknown, index: number, scrubBefore: number): unknown {
  if (index >= scrubBefore || !isRecord(commit)) return commit;
  return Object.fromEntries(
    Object.entries(commit).map(([id, item]) => {
      if (!isRecord(item) || !isRecord(item["p"])) return [id, item];
      const properties: Record<string, unknown> = { ...item["p"] };
      if (typeof properties["tt"] === "string")
        properties["tt"] = `${String(item["e"])} ${id.slice(0, 4)}`;
      if ("nt" in properties && properties["nt"] !== null) properties["nt"] = placeholderNote;
      return [id, { ...item, p: properties }];
    }),
  );
}

async function tapes(path: string, directory: string, scrubBefore: number): Promise<void> {
  const db = new NodeSqlDatabase(path, { readOnly: true });
  try {
    mkdirSync(directory, { recursive: true });
    const client = cloudClient();
    const account = await client.account(credentials());
    const head = await client.head(account.historyKey);
    const write = (name: string, value: unknown): void => {
      writeFileSync(join(directory, name), `${JSON.stringify(value, null, 2)}\n`);
    };
    write("account.json", {
      "SLA-version-accepted": "1",
      email: "user@example.com",
      "history-key": "history-key-1",
      issues: [],
      "maildrop-email": null,
      status: account.status,
    });
    write("head.json", {
      "is-empty": head.isEmpty,
      "latest-schema-version": head.latestSchemaVersion,
      "latest-server-index": head.latestServerIndex,
      "latest-total-content-size": 0,
    });
    const starts = db.exec("SELECT DISTINCT start_index FROM raw_pages ORDER BY start_index");
    for (const row of starts) {
      const start = Number(row["start_index"]);
      const raw = readRawPage(db, start);
      if (raw === undefined) continue;
      const page: unknown = JSON.parse(raw.text);
      if (!isRecord(page) || !Array.isArray(page["items"]))
        throw new Error(`page ${start} is not a page`);
      const items: unknown[] = page["items"];
      write(`items-${start}.json`, {
        ...page,
        items: items.map((commit, offset) => scrubCommit(commit, start + offset, scrubBefore)),
      });
    }
    print({ directory, pages: starts.length, headIndex: head.latestServerIndex });
  } finally {
    db.close();
  }
}

async function main(): Promise<void> {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      pages: { type: "string", default: "25" },
      latency: { type: "string", default: "0" },
      "show-text": { type: "boolean", default: false },
      "scrub-before": { type: "string", default: "1" },
    },
  });
  const [command, first, second] = positionals;
  if (command === "sync" && first !== undefined) {
    await sync(first, Number(values.pages), Number(values.latency));
  } else if (command === "histogram" && first !== undefined) {
    histogram(first);
  } else if (command === "compare" && first !== undefined && second !== undefined) {
    compare(first, second, values["show-text"]);
  } else if (command === "tapes" && first !== undefined && second !== undefined) {
    await tapes(first, second, Number(values["scrub-before"]));
  } else {
    process.stderr.write(`${usage}\n`);
    process.exitCode = 1;
  }
}

await main();
