import { DurableObject } from "cloudflare:workers";
import { createMcpHandler } from "@modelcontextprotocol/server";
import type { McpHttpHandler } from "@modelcontextprotocol/server";
import { systemClock } from "../../core/clock.ts";
import { CloudBackend, coalesceRuns } from "../../core/cloud-backend.ts";
import { ThingsCloudClient } from "../../core/cloud/client.ts";
import type { Credentials } from "../../core/cloud/client.ts";
import { CloudAuthError } from "../../core/cloud/errors.ts";
import { Calendar } from "../../core/readmodel/calendar.ts";
import { appTables, ensureReplicaSchema } from "../../core/replica/schema.ts";
import { requiredNumber } from "../../core/sql.ts";
import { readSyncState } from "../../core/sync/store.ts";
import type { SyncState } from "../../core/sync/store.ts";
import { syncReplica } from "../../core/sync/sync.ts";
import type { SyncReport } from "../../core/sync/sync.ts";
import { nonEmpty } from "../../core/text.ts";
import { createServer } from "../../core/tools/server.ts";
import { version } from "../../core/version.ts";
import { DurableObjectSqlDatabase } from "./sql.ts";

/** Keeps one invocation well inside the free plan's 50 subrequests. */
const pagesPerInvocation = 25;

/** A sync report with what the invocation cost the platform. */
export interface AccountSyncReport extends SyncReport {
  readonly wallMs: number;
  readonly rowsRead: number;
  readonly rowsWritten: number;
}

/**
 * Counts the rows of each replicated table, with the cursor but not the history key or account, and the rows
 * the object has read and written since it started, taken before the count.
 */
export interface ReplicaStats {
  readonly rows: Readonly<Record<string, number>>;
  readonly state: Cursor | null;
  readonly issues: number;
  readonly rowsRead: number;
  readonly rowsWritten: number;
}

/** One Things Cloud account: it owns the replica and its sync cursor, and serves the tools. */
export class ThingsAccount extends DurableObject {
  readonly #db: DurableObjectSqlDatabase;
  readonly #sync: () => Promise<SyncReport>;
  #mcp: McpHttpHandler | undefined;

  constructor(ctx: DurableObjectState, env: Cloudflare.Env) {
    super(ctx, env);
    this.#db = new DurableObjectSqlDatabase(ctx.storage);
    ensureReplicaSchema(this.#db);
    // Overlapping syncs would fold the same page twice, so every caller shares the one that is running.
    this.#sync = coalesceRuns(() => this.#syncStep());
  }

  /** Serves the MCP tools over the replica, syncing it before every call. */
  override async fetch(request: Request): Promise<Response> {
    if (this.#mcp === undefined) {
      const calendar = calendarIn(this.env.THINGS_TIMEZONE);
      if (calendar === undefined) {
        return new Response(
          "THINGS_TIMEZONE must name an IANA time zone, such as Europe/Berlin\n",
          {
            status: 500,
          },
        );
      }
      const backend = new CloudBackend({
        db: this.#db,
        clock: systemClock,
        calendar,
        sync: this.#sync,
        writes: this.env.THINGS_WRITES === "1" ? this.#client() : undefined,
      });
      this.#mcp = createMcpHandler(() => createServer(backend, { version }));
    }
    return this.#mcp.fetch(request);
  }

  /** Advances the replica by one bounded step and schedules the next step until the head is reached. */
  async sync(): Promise<AccountSyncReport> {
    const started = Date.now();
    const read = this.#db.rowsRead;
    const written = this.#db.rowsWritten;
    const report = await this.#sync();
    return {
      ...report,
      wallMs: Date.now() - started,
      rowsRead: this.#db.rowsRead - read,
      rowsWritten: this.#db.rowsWritten - written,
    };
  }

  #client(): ThingsCloudClient {
    return new ThingsCloudClient({
      fetch: (url, init) => fetch(url, init),
      appInstanceId: this.ctx.id.toString(),
    });
  }

  async #syncStep(): Promise<SyncReport> {
    const report = await syncReplica(
      {
        db: this.#db,
        client: this.#client(),
        credentials: () => credentials(this.env),
        clock: systemClock,
      },
      { maxPages: pagesPerInvocation },
    );
    if (!report.done) await this.ctx.storage.setAlarm(Date.now());
    return report;
  }

  override async alarm(): Promise<void> {
    try {
      await this.#sync();
    } catch (error) {
      if (error instanceof CloudAuthError) return;
      throw error;
    }
  }

  /** Reports row counts and the cursor; it never returns item content. */
  stats(): ReplicaStats {
    const { rowsRead, rowsWritten } = this.#db;
    const rows: Record<string, number> = {};
    for (const table of appTables) {
      const [row] = this.#db.exec(`SELECT COUNT(*) AS count FROM ${table}`);
      rows[table] = requiredNumber(row, "count");
    }
    const [issues] = this.#db.exec("SELECT COUNT(*) AS count FROM sync_issues");
    const state = readSyncState(this.#db);
    return {
      rows,
      state: state === undefined ? null : cursorOf(state),
      issues: requiredNumber(issues, "count"),
      rowsRead,
      rowsWritten,
    };
  }
}

/** The sync state without the history key, which reads the account without a password, or the account. */
export type Cursor = Omit<SyncState, "historyKey" | "accountDigest">;

function cursorOf(state: SyncState): Cursor {
  return {
    nextIndex: state.nextIndex,
    foldedIndex: state.foldedIndex,
    headIndex: state.headIndex,
    schemaVersion: state.schemaVersion,
    replicaVersion: state.replicaVersion,
    syncedAt: state.syncedAt,
  };
}

// A secret the deployer never set arrives as undefined, whatever type the config declares.
function calendarIn(zone: string | undefined): Calendar | undefined {
  if (!nonEmpty(zone)) return undefined;
  try {
    return new Calendar(zone);
  } catch {
    return undefined;
  }
}

function credentials(env: Cloudflare.Env): Credentials {
  const email = env.THINGS_EMAIL;
  const password = env.THINGS_PASSWORD;
  if (!nonEmpty(email) || !nonEmpty(password)) {
    throw new Error("THINGS_EMAIL and THINGS_PASSWORD must be set");
  }
  return { email, password };
}
