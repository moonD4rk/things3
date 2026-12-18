import { logLevels } from "../logger.ts";
import { command } from "./context.ts";
import { UsageError } from "./parse.ts";

/** Serves the Model Context Protocol over standard input and output. */
export const mcpCommand = command({
  name: "mcp",
  use: "mcp",
  summary: "Serve the Model Context Protocol over stdio for AI assistants",
  long: `mcp runs a local Model Context Protocol server over stdio, exposing the same
verbs as the CLI as MCP tools. "things3 setup" registers it with the agents on
this machine; any other MCP client launches it with
{"command": "things3", "args": ["mcp"]}. On the local backend reads query the
database and writes run through the Things URL scheme; on the cloud backend both
go through a replica synced with Things Cloud. Logs go to stderr; stdout carries
the protocol. The server stops at the end of standard input or on SIGINT/SIGTERM.`,
  group: "Agents",
  examples: [
    "things3 mcp",
    "things3 mcp --read-only",
    "things3 mcp --max-limit 20",
    "things3 mcp --backend cloud",
  ],
  args: [0, 0],
  flags: {
    "read-only": { kind: "boolean", usage: "register only the read tools" },
    "log-level": {
      kind: "string",
      usage: "log level: debug, info, warn, or error",
      fallback: "info",
      completes: logLevels,
    },
    "max-limit": {
      kind: "integer",
      usage: "cap the list page size for the session; 0 uses the built-in maximum",
    },
  },
  run: async (call) => {
    const maxLimit = call.flags.integer("max-limit") ?? 0;
    if (maxLimit < 0) {
      throw new UsageError(
        `invalid --max-limit ${maxLimit}: use 0 for the built-in maximum, or a positive page size`,
      );
    }
    const name = call.flags.string("log-level") ?? "info";
    const logLevel = logLevels.find((level) => level === name.toLowerCase());
    if (logLevel === undefined) {
      throw new UsageError(
        `invalid log level ${JSON.stringify(name)}: use debug, info, warn, or error`,
      );
    }
    await call.env.serve(call.selection, {
      readOnly: call.flags.boolean("read-only"),
      maxLimit,
      logLevel,
    });
  },
});
