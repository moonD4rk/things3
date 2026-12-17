import type { LogFields, Logger } from "../../core/logger.ts";

/** LogLevel is the least severe level that reaches standard error. */
export type LogLevel = "debug" | "info" | "warn" | "error";

/** logLevels lists the levels from the most to the least verbose. */
export const logLevels: readonly LogLevel[] = ["debug", "info", "warn", "error"];

/** stderrLogger writes one JSON object per line to stderr, keeping stdout free for output. */
export const stderrLogger: Logger = leveledLogger("debug");

/** leveledLogger writes to stderr as stderrLogger does, dropping lines below the level. */
export function leveledLogger(level: LogLevel): Logger {
  const rank = logLevels.indexOf(level);
  return {
    info: (message, fields) => {
      if (rank <= logLevels.indexOf("info")) write("info", message, fields);
    },
    warn: (message, fields) => {
      if (rank <= logLevels.indexOf("warn")) write("warn", message, fields);
    },
  };
}

function write(level: string, message: string, fields: LogFields | undefined): void {
  process.stderr.write(`${JSON.stringify({ level, message, ...fields })}\n`);
}
