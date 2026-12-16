import type { LogFields, Logger } from "../../core/logger.ts";

/** stderrLogger writes one JSON object per line to stderr, keeping stdout free for output. */
export const stderrLogger: Logger = {
  info: (message, fields) => {
    write("info", message, fields);
  },
  warn: (message, fields) => {
    write("warn", message, fields);
  },
};

function write(level: string, message: string, fields: LogFields | undefined): void {
  process.stderr.write(`${JSON.stringify({ level, message, ...fields })}\n`);
}
