#!/usr/bin/env node
import { closeSync, mkdirSync, openSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import type { Backend } from "../../core/backend.ts";
import { systemClock } from "../../core/clock.ts";
import { ThingsCloudClient } from "../../core/cloud/client.ts";
import type { Logger } from "../../core/logger.ts";
import { Calendar } from "../../core/readmodel/calendar.ts";
import { ReadModel } from "../../core/readmodel/store.ts";
import { defaultConfirmOptions } from "../../core/scheme/confirm.ts";
import { readAuthToken, SchemeWriter } from "../../core/scheme/writer.ts";
import { CloudBackend, singleFlight } from "../../core/sync/backend.ts";
import { syncReplica } from "../../core/sync/sync.ts";
import { createServer } from "../../core/tools/server.ts";
import { version } from "../../core/version.ts";
import { findDatabase, openAppDatabase } from "./database.ts";
import { leveledLogger, logLevels } from "./logger.ts";
import type { LogLevel } from "./logger.ts";
import { schemeRunner } from "./scheme.ts";
import { NodeSqlDatabase } from "./sqlite.ts";

const usage = `things3 serves Things 3 to AI assistants over the Model Context Protocol.

Usage:
  things3 mcp [options]   serve the MCP tools over stdio
  things3 version         print the version

Options for mcp:
  --backend local|cloud   read the Mac app's database (local, the default) or a replica
                          synced from Things Cloud (cloud); overrides THINGS_BACKEND
  --db PATH               the Things database for the local backend; overrides THINGSDB
  --replica PATH          the replica file for the cloud backend; overrides THINGS_REPLICA
  --read-only             register only the read tools
  --max-limit N           cap the list page size for the session; 0 uses the built-in maximum
  --log-level LEVEL       debug, info, warn, or error (default info)

Today comes from THINGS_TIMEZONE, an IANA time zone, or else from the system. The cloud
backend signs in with THINGS_EMAIL and THINGS_PASSWORD.
`;

/** UsageError is a command line that cannot be run as given. */
class UsageError extends Error {}

/** Opened is a backend with what must be closed when the server stops. */
interface Opened {
  readonly backend: Backend;
  close(): void;
}

/** main runs the command line and resolves with the exit code. */
export async function main(args: readonly string[]): Promise<number> {
  const [command, ...rest] = args;
  try {
    if (command === "version") {
      process.stdout.write(`things3 ${version}\n`);
      return 0;
    }
    if (command === "mcp") return await serve(rest);
    if (command === undefined || command === "help" || command === "--help" || command === "-h") {
      process.stdout.write(usage);
      return 0;
    }
    throw new UsageError(`unknown command "${command}"`);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`things3: ${message}\n`);
    if (error instanceof UsageError) process.stderr.write(`\n${usage}`);
    return error instanceof UsageError ? 2 : 1;
  }
}

async function serve(args: readonly string[]): Promise<number> {
  const { values } = parsed(() =>
    parseArgs({
      args: [...args],
      options: {
        backend: { type: "string" },
        db: { type: "string" },
        replica: { type: "string" },
        "read-only": { type: "boolean", default: false },
        "max-limit": { type: "string", default: "0" },
        "log-level": { type: "string", default: "info" },
      },
      strict: true,
      allowPositionals: false,
    }),
  );
  const maxLimit = Number(values["max-limit"]);
  if (!Number.isInteger(maxLimit) || maxLimit < 0) {
    throw new UsageError(
      `invalid --max-limit ${values["max-limit"]}: use 0 for the built-in maximum, or a positive page size`,
    );
  }
  const logger = leveledLogger(logLevel(values["log-level"]));
  const kind = values.backend ?? nonEmpty(process.env["THINGS_BACKEND"]) ?? "local";
  let opened: Opened;
  if (kind === "local") opened = openLocal(values.db);
  else if (kind === "cloud") opened = openCloud(values.replica, logger);
  else throw new UsageError(`invalid backend "${kind}": use local or cloud`);

  const readOnly = values["read-only"];
  const handle = serveStdio(
    () =>
      createServer(opened.backend, { version, readOnly, ...(maxLimit > 0 ? { maxLimit } : {}) }),
    {
      onerror: (error) => {
        logger.warn("protocol error", { error: error.message });
      },
    },
  );
  logger.info("serving MCP over stdio", { backend: kind, readOnly });
  await new Promise<void>((resolve) => {
    const stop = (): void => {
      void handle.close().finally(() => {
        process.stdin.destroy();
        resolve();
      });
    };
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    // A pipe closes at end of input; a file or /dev/null only ends.
    process.stdin.once("end", resolve);
    process.stdin.once("close", resolve);
  });
  opened.close();
  return 0;
}

function openLocal(path: string | undefined): Opened {
  const db = openAppDatabase(
    findDatabase({ path, environment: process.env["THINGSDB"], home: homedir() }),
  );
  const model = new ReadModel(db, systemClock, accountCalendar());
  const scheme = schemeRunner();
  return {
    backend: {
      kind: "local",
      model,
      prepare: () => Promise.resolve(),
      open: scheme.open,
      writer: new SchemeWriter({
        model,
        token: () => readAuthToken(db),
        run: scheme.send,
        confirm: defaultConfirmOptions(systemClock),
      }),
    },
    close: () => {
      db.close();
    },
  };
}

function openCloud(path: string | undefined, logger: Logger): Opened {
  const email = nonEmpty(process.env["THINGS_EMAIL"]);
  const password = nonEmpty(process.env["THINGS_PASSWORD"]);
  if (email === undefined || password === undefined) {
    throw new Error("the cloud backend needs THINGS_EMAIL and THINGS_PASSWORD");
  }
  const calendar = accountCalendar();
  const db = new NodeSqlDatabase(replicaPath(path));
  const client = new ThingsCloudClient({
    fetch: (url, init) => fetch(url, init),
    appInstanceId: "things3-node",
  });
  const sync = singleFlight(async () => {
    const report = await syncReplica({
      db,
      client,
      credentials: () => ({ email, password }),
      clock: systemClock,
      logger,
    });
    if (report.commits > 0)
      logger.info("synced", { commits: report.commits, head: report.headIndex });
    return report;
  });
  const writes = process.env["THINGS_WRITES"] === "1" ? client : undefined;
  return {
    backend: new CloudBackend({ db, clock: systemClock, calendar, sync, writes, logger }),
    close: () => {
      db.close();
    },
  };
}

// The replica holds the account's tasks and its history key, so only the user may read it.
function replicaPath(given: string | undefined): string {
  const dataHome = nonEmpty(process.env["XDG_DATA_HOME"]) ?? join(homedir(), ".local", "share");
  const path =
    nonEmpty(given) ??
    nonEmpty(process.env["THINGS_REPLICA"]) ??
    join(dataHome, "things3", "replica.sqlite");
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  closeSync(openSync(path, "a", 0o600));
  return path;
}

function parsed<T>(parse: () => T): T {
  try {
    return parse();
  } catch (error) {
    if (
      error instanceof TypeError &&
      "code" in error &&
      String(error.code).startsWith("ERR_PARSE_ARGS")
    ) {
      throw new UsageError(error.message);
    }
    throw error;
  }
}

function logLevel(name: string): LogLevel {
  const level = logLevels.find((candidate) => candidate === name.toLowerCase());
  if (level === undefined) {
    throw new UsageError(`invalid log level "${name}": use debug, info, warn, or error`);
  }
  return level;
}

function accountCalendar(): Calendar {
  const zone = nonEmpty(process.env["THINGS_TIMEZONE"]);
  if (zone === undefined) return new Calendar(systemTimeZone());
  try {
    return new Calendar(zone);
  } catch {
    throw new UsageError("THINGS_TIMEZONE must name an IANA time zone, such as Europe/Berlin");
  }
}

// An empty or unknown TZ leaves the platform without a zone; Go reads that as UTC, and so does this.
function systemTimeZone(): string {
  const zone: unknown = new Intl.DateTimeFormat().resolvedOptions().timeZone;
  return typeof zone === "string" && zone !== "Etc/Unknown" ? zone : "UTC";
}

function nonEmpty(value: string | undefined): string | undefined {
  return value === undefined || value === "" ? undefined : value;
}

if (import.meta.main) process.exitCode = await main(process.argv.slice(2));
