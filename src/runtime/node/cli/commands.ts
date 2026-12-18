import type { Call } from "./context.ts";
import { mcpCommand } from "./mcp.ts";
import { openCommand } from "./open.ts";
import type { Command } from "./parse.ts";
import { readCommands } from "./reads.ts";
import { setupCommand } from "./setup.ts";
import { writeCommands } from "./writes.ts";

/** The subcommands of things3, in help order. */
export const commands: readonly Command<Call>[] = [
  ...readCommands,
  ...writeCommands,
  openCommand,
  mcpCommand,
  setupCommand,
];
