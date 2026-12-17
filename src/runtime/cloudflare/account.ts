import { DurableObject } from "cloudflare:workers";
import { createMcpHandler } from "@modelcontextprotocol/server";
import type { McpHttpHandler } from "@modelcontextprotocol/server";
import { systemClock } from "../../core/clock.ts";
import { ThingsCloudClient } from "../../core/cloud/client.ts";
import type { Credentials } from "../../core/cloud/client.ts";
import { CloudAuthError } from "../../core/cloud/errors.ts";
import { Calendar } from "../../core/readmodel/calendar.ts";
import { appTables, ensureReplicaSchema } from "../../core/replica/schema.ts";
import { numberColumn } from "../../core/sql.ts";
import { readSyncState } from "../../core/sync/store.ts";
import type { SyncState } from "../../core/sync/store.ts";
import { CloudBackend, singleFlight } from "../../core/sync/backend.ts";
import { syncReplica } from "../../core/sync/sync.ts";
import type { SyncReport } from "../../core/sync/sync.ts";
import { createServer } from "../../core/tools/server.ts";
import { version } from "../../core/version.ts";
import { DurableObjectSqlDatabase } from "./sql.ts";

/** pagesPerInvocation keeps one invocation well inside the free plan's 50 subrequests. */
const pagesPerInvocation = 25;

/** AccountSyncReport is a sync report with what the invocation cost the platform. */
export interface AccountSyncReport extends SyncReport {
  readonly wallMs: number;
  readonly rowsRead: number;
  readonly rowsWritten: number;
}

/** ReplicaStats counts the rows of each replicated table, with the cursor but not the history key or account. */
export interface ReplicaStats {
  readonly rows: Readonly<Record<string, number>>;
  readonly state: Cursor | null;
  readonly issues: number;
}

/** ThingsAccount is one Things Cloud account: it owns the replica and its sync cursor, and serves the tools. */
export class ThingsAccount extends DurableObject {
  readonly #db: DurableObjectSqlDatabase;
  readonly #sync: () => Promise<SyncReport>;
  #mcp: McpHttpHandler | undefined;

  constructor(ctx: DurableObjectState, env: Cloudflare.Env) {
    super(ctx, env);
    this.#db = new DurableObjectSqlDatabase(ctx.storage);
    ensureReplicaSchema(this.#db);
    // Overlapping syncs would fold the same page twice, so every caller shares the one that is running.
    this.#sync = singleFlight(() => this.#syncStep());
  }

  /** fetch serves the MCP tools over the replica, syncing it before every call. */
  override async fetch(request: Request): Promise<Response> {
    if (this.#mcp === undefined) {
      const zone = this.env.THINGS_TIMEZONE;
      let calendar: Calendar;
      try {
        calendar = new Calendar(zone ?? "");
      } catch {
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

  /** sync advances the replica by one bounded step and schedules the next step until the head is reached. */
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

  /** stats reports row counts and the cursor; it never returns item content. */
  stats(): ReplicaStats {
    const rows: Record<string, number> = {};
    for (const table of appTables) {
      const [row] = this.#db.exec(`SELECT COUNT(*) AS count FROM ${table}`);
      rows[table] = row === undefined ? 0 : (numberColumn(row, "count") ?? 0);
    }
    const [issues] = this.#db.exec("SELECT COUNT(*) AS count FROM sync_issues");
    const state = readSyncState(this.#db);
    return {
      rows,
      state: state === undefined ? null : cursorOf(state),
      issues: issues === undefined ? 0 : (numberColumn(issues, "count") ?? 0),
    };
  }
}

/** Cursor is the sync state without the history key, which reads the account without a password, or the account. */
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

function credentials(env: Cloudflare.Env): Credentials {
  const email = env.THINGS_EMAIL;
  const password = env.THINGS_PASSWORD;
  if (email === undefined || email === "" || password === undefined || password === "") {
    throw new Error("THINGS_EMAIL and THINGS_PASSWORD must be set");
  }
  return { email, password };
}
