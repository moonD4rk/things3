import { DurableObject } from "cloudflare:workers";
import { createMcpHandler } from "@modelcontextprotocol/server";
import type { McpHttpHandler } from "@modelcontextprotocol/server";
import { systemClock } from "../../core/clock.ts";
import { CloudBackend, coalesceRuns } from "../../core/cloud-backend.ts";
import { ThingsCloudClient } from "../../core/cloud/client.ts";
import type { Credentials } from "../../core/cloud/client.ts";
import { CloudAuthError } from "../../core/cloud/errors.ts";
import { Calendar } from "../../core/readmodel/calendar.ts";
import { ensureReplicaSchema } from "../../core/replica/schema.ts";
import { syncReplica } from "../../core/sync/sync.ts";
import type { SyncReport } from "../../core/sync/sync.ts";
import { nonEmpty } from "../../core/text.ts";
import { createServer } from "../../core/tools/server.ts";
import { version } from "../../core/version.ts";
import { DurableObjectSqlDatabase } from "./sql.ts";

/** Keeps one invocation well inside the free plan's 50 subrequests. */
const pagesPerInvocation = 25;

/** What the caller's bearer token grants: every tool, or the read tools alone. */
export type Access = "full" | "read";

/** Carries the caller's access from the Worker, which overwrites any value the caller sent. */
export const accessHeader = "things3-access";

/** One Things Cloud account: it owns the replica and its sync cursor, and serves the tools. */
export class ThingsAccount extends DurableObject {
  readonly #db: DurableObjectSqlDatabase;
  readonly #sync: () => Promise<SyncReport>;
  readonly #handlers = new Map<Access, McpHttpHandler>();
  #backend: CloudBackend | undefined;

  constructor(ctx: DurableObjectState, env: Cloudflare.Env) {
    super(ctx, env);
    this.#db = new DurableObjectSqlDatabase(ctx.storage);
    ensureReplicaSchema(this.#db);
    // Overlapping syncs would fold the same page twice, so every caller shares the one that is running.
    this.#sync = coalesceRuns(() => this.#syncStep());
  }

  /** Serves the MCP tools over the replica, syncing it before every call; read access gets no writes and no `open`. */
  override async fetch(request: Request): Promise<Response> {
    // Anything but an explicit grant of everything gets the reads, the smaller surface.
    const access: Access = request.headers.get(accessHeader) === "full" ? "full" : "read";
    let handler = this.#handlers.get(access);
    if (handler === undefined) {
      const backend = this.#cloudBackend();
      if (backend === undefined) {
        return new Response(
          "THINGS_TIMEZONE must name an IANA time zone, such as Europe/Berlin\n",
          {
            status: 500,
          },
        );
      }
      const readOnly = access === "read";
      handler = createMcpHandler(() => createServer(backend, { version, readOnly }));
      this.#handlers.set(access, handler);
    }
    return handler.fetch(request);
  }

  #cloudBackend(): CloudBackend | undefined {
    if (this.#backend === undefined) {
      const calendar = calendarIn(this.env.THINGS_TIMEZONE);
      if (calendar === undefined) return undefined;
      this.#backend = new CloudBackend({
        db: this.#db,
        clock: systemClock,
        calendar,
        sync: this.#sync,
        writes: this.env.THINGS_WRITES === "1" ? this.#client() : undefined,
      });
    }
    return this.#backend;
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
