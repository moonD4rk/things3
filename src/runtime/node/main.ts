#!/usr/bin/env node
import { closeSync, mkdirSync, openSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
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
import { runCli } from "./cli/cli.ts";
import type { Opened, Selection, ServeOptions } from "./cli/commands.ts";
import { UsageError } from "./cli/parse.ts";
import { leveledLogger } from "./logger.ts";
import { schemeRunner } from "./scheme.ts";
import { NodeSqlDatabase } from "./sqlite.ts";

/** Runs the command line and resolves with the exit code. */
export function main(args: readonly string[]): Promise<number> {
  return runCli(args, {
    stdout: (text) => {
      process.stdout.write(text);
    },
    stderr: (text) => {
      process.stderr.write(text);
    },
    open: (selection) => openBackend(selection, leveledLogger("warn")),
    serve,
  });
}

function openBackend(selection: Selection, logger: Logger): Opened {
  const kind = selection.backend ?? nonEmpty(process.env["THINGS_BACKEND"]) ?? "local";
  if (kind === "local") return openLocal(selection);
  if (kind === "cloud") return openCloud(selection, logger);
  throw new UsageError(`invalid backend "${kind}": use local or cloud`);
}

async function serve(selection: Selection, options: ServeOptions): Promise<void> {
  const logger = leveledLogger(options.logLevel);
  const opened = openBackend(selection, logger);
  const { readOnly, maxLimit } = options;
  const handle = serveStdio(
    () =>
      createServer(opened.backend, { version, readOnly, ...(maxLimit > 0 ? { maxLimit } : {}) }),
    {
      onerror: (error) => {
        logger.warn("protocol error", { error: error.message });
      },
    },
  );
  logger.info("serving MCP over stdio", { backend: opened.backend.kind, readOnly });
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
}

function openLocal(selection: Selection): Opened {
  const db = openAppDatabase(
    findDatabase({ path: selection.db, environment: process.env["THINGSDB"], home: homedir() }),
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
        mode: selection.writeMode,
      }),
    },
    close: () => {
      db.close();
    },
  };
}

function openCloud(selection: Selection, logger: Logger): Opened {
  const email = nonEmpty(process.env["THINGS_EMAIL"]);
  const password = nonEmpty(process.env["THINGS_PASSWORD"]);
  if (email === undefined || password === undefined) {
    throw new Error("the cloud backend needs THINGS_EMAIL and THINGS_PASSWORD");
  }
  const calendar = accountCalendar();
  const db = new NodeSqlDatabase(replicaPath(selection.replica));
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
  // A preview commits nothing, so it needs no permission to write.
  const writing = process.env["THINGS_WRITES"] === "1" || selection.writeMode === "preview";
  return {
    backend: new CloudBackend({
      db,
      clock: systemClock,
      calendar,
      sync,
      writes: writing ? client : undefined,
      writeMode: selection.writeMode,
      logger,
    }),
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

function accountCalendar(): Calendar {
  const zone = nonEmpty(process.env["THINGS_TIMEZONE"]);
  if (zone === undefined) return new Calendar(systemTimeZone());
  try {
    return new Calendar(zone);
  } catch (error) {
    throw new UsageError("THINGS_TIMEZONE must name an IANA time zone, such as Europe/Berlin", {
      cause: error,
    });
  }
}

// An empty or unknown TZ leaves the platform without a zone, which counts as UTC.
function systemTimeZone(): string {
  const zone: unknown = new Intl.DateTimeFormat().resolvedOptions().timeZone;
  return typeof zone === "string" && zone !== "Etc/Unknown" ? zone : "UTC";
}

function nonEmpty(value: string | undefined): string | undefined {
  return value === undefined || value === "" ? undefined : value;
}

if (import.meta.main) process.exitCode = await main(process.argv.slice(2));
