import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { isRecord } from "../../../core/json.ts";
import { command } from "./context.ts";
import type { Selection } from "./context.ts";
import { skillStub, stubMarker } from "./guide.ts";
import { commandLine, packageName } from "./host.ts";
import type { Host, Launcher, ProgramResult } from "./host.ts";
import { UsageError } from "./parse.ts";
import type { Flags } from "./parse.ts";
import { encode } from "./render.ts";
import type { Format } from "./render.ts";

/** A part of things3 that setup installs into an agent. */
export type Part = "mcp" | "skill";

/** How a part stands in an agent, before setup or remove touches it. */
export type State = "missing" | "installed" | "broken" | "foreign" | "unsupported" | "unavailable";

/** What setup or remove did to a part, or would do in a dry run. */
export type Change = "added" | "updated" | "replaced" | "removed" | "skipped" | "failed";

/** One part of one agent in a report. */
export interface PartReport {
  readonly part: Part;
  readonly state: State;
  readonly change?: Change;
  /** The registered command line, the skill's path, or why the part cannot be installed. */
  readonly detail: string;
}

/** One agent in a report. */
export interface AgentReport {
  readonly agent: string;
  readonly name: string;
  readonly found: boolean;
  readonly parts: readonly PartReport[];
}

const serverName = "things3";
const parts: readonly Part[] = ["mcp", "skill"];
const agentIds: readonly string[] = ["claude-code", "claude-desktop"];

interface Found {
  readonly state: State;
  /** Whether the part is exactly what setup would write now. */
  readonly current: boolean;
  readonly detail: string;
}

interface Target {
  readonly part: Part;
  inspect(): Found;
  install(): Promise<void>;
  remove(): Promise<void>;
}

interface Agent {
  readonly id: string;
  readonly name: string;
  readonly found: boolean;
  readonly targets: readonly Target[];
  /** What the agent's owner must still do for a server on the cloud backend. */
  readonly cloudNote?: string;
}

function agentsOf(host: Host, server: readonly string[]): Agent[] {
  return [claudeCode(host, server), claudeDesktop(host, server)];
}

function claudeCode(host: Host, server: readonly string[]): Agent {
  const given = host.variable("CLAUDE_CONFIG_DIR");
  const folder = given ?? join(host.home, ".claude");
  const settings = join(given ?? host.home, ".claude.json");
  const program = host.find("claude");
  const words = [...host.launcher.portable, ...server];
  const byHand = `claude mcp add --scope user ${serverName} -- ${commandLine(words)}`;
  const claude = async (...args: string[]): Promise<void> => {
    if (program === undefined) throw new Error(`claude is not on PATH; run: ${byHand}`);
    const ran = await host.run(program, ["mcp", ...args]).catch((error: unknown) => {
      throw new Error(`claude could not be started; run: ${byHand}`, { cause: error });
    });
    if (ran.code !== 0) throw new Error(`claude mcp ${args[0] ?? ""} failed: ${outputOf(ran)}`);
  };
  return {
    id: "claude-code",
    name: "Claude Code",
    found: program !== undefined || existsSync(folder),
    targets: [
      {
        part: "mcp",
        inspect: () => {
          const entry = serverEntry(readJson(settings));
          if (entry === undefined && program === undefined) {
            return { state: "unavailable", current: false, detail: "claude is not on PATH" };
          }
          return compare(entry, words, host.launcher);
        },
        install: async () => {
          if (serverEntry(readJson(settings)) !== undefined) {
            await claude("remove", "--scope", "user", serverName);
          }
          await claude("add", "--scope", "user", serverName, "--", ...words);
        },
        remove: () => claude("remove", "--scope", "user", serverName),
      },
      skillTarget(
        join(folder, "skills", serverName, "SKILL.md"),
        commandLine(host.launcher.portable),
      ),
    ],
  };
}

function claudeDesktop(host: Host, server: readonly string[]): Agent {
  const folder = desktopFolder(host);
  const name = "Claude Desktop";
  if (folder === undefined) return { id: "claude-desktop", name, found: false, targets: [] };
  const path = join(folder, "claude_desktop_config.json");
  const words = [...host.launcher.absolute, ...server];
  const servers = (): { config: Record<string, unknown>; servers: Record<string, unknown> } => {
    const config = readJson(path) ?? {};
    const held = isRecord(config) ? (config["mcpServers"] ?? {}) : undefined;
    if (!isRecord(config) || !isRecord(held)) {
      throw new Error(`${path} does not hold the settings of Claude Desktop`);
    }
    return { config, servers: held };
  };
  return {
    id: "claude-desktop",
    name,
    found: existsSync(folder),
    cloudNote: `Claude Desktop starts the server without your shell's environment: add both to "env" of the ${serverName} entry in ${path}.`,
    targets: [
      {
        part: "mcp",
        inspect: () => compare(serverEntry(readJson(path)), words, host.launcher),
        install: () => {
          const held = servers();
          const present = held.servers[serverName];
          const [program = "", ...args] = words;
          const entry = { ...(isRecord(present) ? present : {}), command: program, args };
          writeSettings(path, {
            ...held.config,
            mcpServers: { ...held.servers, [serverName]: entry },
          });
          return Promise.resolve();
        },
        remove: () => {
          const held = servers();
          const kept = Object.entries(held.servers).filter(([key]) => key !== serverName);
          writeSettings(path, { ...held.config, mcpServers: Object.fromEntries(kept) });
          return Promise.resolve();
        },
      },
      {
        part: "skill",
        inspect: () => ({
          state: "unsupported",
          current: false,
          detail: "a skill is added in the app",
        }),
        install: () => Promise.resolve(),
        remove: () => Promise.resolve(),
      },
    ],
  };
}

function desktopFolder(host: Host): string | undefined {
  if (host.platform === "darwin") {
    return join(host.home, "Library", "Application Support", "Claude");
  }
  if (host.platform === "win32") {
    const roaming = host.variable("APPDATA");
    return roaming === undefined ? undefined : join(roaming, "Claude");
  }
  return undefined;
}

function skillTarget(path: string, program: string): Target {
  const expected = skillStub(program);
  return {
    part: "skill",
    inspect: () => {
      const present = existsSync(path) ? readFileSync(path, "utf8") : undefined;
      if (present === undefined) return { state: "missing", current: false, detail: path };
      const ours = present.includes(stubMarker);
      return { state: ours ? "installed" : "foreign", current: present === expected, detail: path };
    },
    install: () => {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, expected);
      return Promise.resolve();
    },
    remove: () => {
      rmSync(path, { force: true });
      const folder = dirname(path);
      if (existsSync(folder) && readdirSync(folder).length === 0) rmdirSync(folder);
      return Promise.resolve();
    },
  };
}

function compare(
  entry: Record<string, unknown> | undefined,
  words: readonly string[],
  launcher: Launcher,
): Found {
  if (entry === undefined) return { state: "missing", current: false, detail: commandLine(words) };
  const registered = wordsOf(entry);
  const detail = registered.length === 0 ? "not a command" : commandLine(registered);
  const start = registered.slice(0, Math.max(0, registered.indexOf("mcp")));
  if (!startsThings3(start, launcher)) return { state: "foreign", current: false, detail };
  if (start.some((word) => isAbsolute(word) && !existsSync(word))) {
    return { state: "broken", current: false, detail };
  }
  return { state: "installed", current: sameWords(registered, words), detail };
}

// An entry is things3's own when it runs the mcp command of a program named things3, whatever its flags.
function startsThings3(start: readonly string[], launcher: Launcher): boolean {
  if (start.length === 0) return false;
  if (sameWords(start, launcher.portable) || sameWords(start, launcher.absolute)) return true;
  const last = start.at(-1) ?? "";
  return last === packageName || /^things3(?:\.js)?$/u.test(last.split(/[\\/]/u).at(-1) ?? "");
}

function sameWords(one: readonly string[], other: readonly string[]): boolean {
  return one.length === other.length && one.every((word, index) => word === other[index]);
}

function wordsOf(entry: Record<string, unknown>): string[] {
  const program = entry["command"];
  if (typeof program !== "string") return [];
  const args: unknown = entry["args"];
  const rest: unknown[] = Array.isArray(args) ? args : [];
  return [program, ...rest.filter((arg) => typeof arg === "string")];
}

function serverEntry(settings: unknown): Record<string, unknown> | undefined {
  const servers = isRecord(settings) ? settings["mcpServers"] : undefined;
  const entry = isRecord(servers) ? servers[serverName] : undefined;
  return isRecord(entry) ? entry : undefined;
}

function readJson(path: string): unknown {
  if (!existsSync(path)) return undefined;
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
    return parsed;
  } catch (error) {
    throw new Error(`${path} is not valid JSON`, { cause: error });
  }
}

// The settings may hold the secrets of other servers, so a rewrite keeps the file's mode.
function writeSettings(path: string, settings: Record<string, unknown>): void {
  const mode = existsSync(path) ? statSync(path).mode & 0o777 : 0o600;
  mkdirSync(dirname(path), { recursive: true });
  const draft = `${path}.things3-${process.pid}.tmp`;
  writeFileSync(draft, `${JSON.stringify(settings, null, 2)}\n`, { mode });
  renameSync(draft, path);
}

function outputOf(ran: ProgramResult): string {
  return (ran.stderr.trim() || ran.stdout.trim() || `exit code ${ran.code}`).replaceAll("\n", " ");
}

function serverWords(selection: Selection, host: Host, readOnly: boolean): string[] {
  const backend = selection.backend ?? host.variable("THINGS_BACKEND") ?? "local";
  if (backend !== "local" && backend !== "cloud") {
    throw new UsageError(`invalid backend "${backend}": use local or cloud`);
  }
  if (backend === "local" && host.platform !== "darwin") {
    throw new UsageError(
      "the local backend needs a Mac that runs Things: rerun with --backend cloud to reach the account through Things Cloud",
    );
  }
  return [
    "mcp",
    ...(backend === "cloud" ? ["--backend", "cloud"] : []),
    ...(selection.db === undefined ? [] : ["--db", resolve(selection.db)]),
    ...(selection.replica === undefined ? [] : ["--replica", resolve(selection.replica)]),
    ...(readOnly ? ["--read-only"] : []),
  ];
}

interface Chosen {
  readonly agents: readonly string[];
  readonly only: string | undefined;
}

interface Selected {
  readonly agents: readonly Agent[];
  /** The parts of an agent to act on: none of an agent that was not found. */
  readonly targetsOf: (agent: Agent) => readonly Target[];
}

// Agents named with --agent must be there; without it, the ones found are set up and the rest reported.
function choose(agents: readonly Agent[], chosen: Chosen): Selected {
  for (const id of chosen.agents) {
    const agent = agents.find((candidate) => candidate.id === id);
    if (agent === undefined) {
      throw new UsageError(`unknown agent "${id}": use ${or.format(agentIds)}`);
    }
    if (!agent.found) throw new UsageError(`${agent.name} was not found on this machine`);
  }
  if (chosen.only !== undefined && !parts.some((part) => part === chosen.only)) {
    throw new UsageError(`--only takes ${or.format(parts)}, not "${chosen.only}"`);
  }
  return {
    agents:
      chosen.agents.length === 0
        ? agents
        : agents.filter((agent) => chosen.agents.includes(agent.id)),
    targetsOf: (agent) =>
      agent.found
        ? agent.targets.filter((target) => chosen.only === undefined || target.part === chosen.only)
        : [],
  };
}

const or = new Intl.ListFormat("en", { type: "disjunction" });
const and = new Intl.ListFormat("en", { type: "conjunction" });

type Verb = "setup" | "remove";

function changeFor(verb: Verb, found: Found, force: boolean): Change | undefined {
  const { state } = found;
  if (state === "unsupported" || state === "unavailable") return undefined;
  if (state === "foreign") {
    if (!force) return "skipped";
    return verb === "setup" ? "replaced" : "removed";
  }
  if (verb === "remove") return state === "missing" ? undefined : "removed";
  if (state === "missing") return "added";
  return found.current ? undefined : "updated";
}

interface Outcome {
  readonly reports: AgentReport[];
  readonly problems: string[];
}

async function apply(
  verb: Verb,
  selected: Selected,
  force: boolean,
  dryRun: boolean,
): Promise<Outcome> {
  const reports: AgentReport[] = [];
  const problems: string[] = [];
  for (const agent of selected.agents) {
    const rows: PartReport[] = [];
    for (const target of selected.targetsOf(agent)) {
      const found = target.inspect();
      let change = changeFor(verb, found, force);
      let detail = found.detail;
      if (change === "skipped") {
        problems.push(
          `${agent.name} has a ${serverName} ${target.part === "mcp" ? "server" : "skill"} that setup did not write (${found.detail}); rerun with --force to ${verb === "setup" ? "replace" : "remove"} it`,
        );
      } else if (change !== undefined && !dryRun) {
        try {
          await (verb === "setup" ? target.install() : target.remove());
          if (verb === "setup") detail = target.inspect().detail;
        } catch (error) {
          change = "failed";
          detail = error instanceof Error ? error.message : String(error);
          problems.push(`${agent.name} ${target.part}: ${detail}`);
        }
      }
      rows.push({
        part: target.part,
        state: found.state,
        ...(change === undefined ? {} : { change }),
        detail,
      });
    }
    reports.push({ agent: agent.id, name: agent.name, found: agent.found, parts: rows });
  }
  return { reports, problems };
}

interface Printed {
  readonly action: "setup" | "status" | "remove";
  readonly dryRun: boolean;
  readonly reports: readonly AgentReport[];
  readonly notes: readonly string[];
}

function print(printed: Printed, format: Format): string {
  const { action, dryRun, reports, notes } = printed;
  if (format !== "text") {
    return encode(
      {
        action,
        ...(dryRun ? { dry_run: true } : {}),
        agents: reports,
        ...(notes.length > 0 ? { notes } : {}),
      },
      format,
    );
  }
  const blocks = reports.map((report) =>
    [
      report.found ? report.name : `${report.name} (not found)`,
      ...report.parts.map(
        (row) => `  ${row.part.padEnd(5)}  ${labelOf(row).padEnd(11)}  ${row.detail}`,
      ),
    ].join("\n"),
  );
  if (notes.length > 0) blocks.push(notes.join("\n"));
  if (dryRun) blocks.push("Dry run: nothing was changed.");
  return `${blocks.join("\n\n")}\n`;
}

// A part that setup leaves alone because it is already as it should be reads as current.
function labelOf(row: PartReport): string {
  if (row.change !== undefined) return row.change;
  return row.state === "installed" ? "current" : row.state;
}

function notesOf(
  agents: readonly Agent[],
  reports: readonly AgentReport[],
  server: readonly string[],
  host: Host,
): string[] {
  const changed = reports.filter((report) =>
    report.parts.some(
      (row) => row.change !== undefined && row.change !== "skipped" && row.change !== "failed",
    ),
  );
  if (changed.length === 0) return [];
  const notes = [`Restart ${and.format(changed.map((report) => report.name))} to load the change.`];
  if (server.includes("--backend")) {
    notes.push(
      "The server reads THINGS_EMAIL and THINGS_PASSWORD from its environment; setup never stores them.",
    );
    for (const agent of agents) {
      if (agent.cloudNote !== undefined && changed.some((report) => report.agent === agent.id)) {
        notes.push(agent.cloudNote);
      }
    }
  } else if (host.platform === "darwin") {
    notes.push("To let an assistant write, turn on Things URLs in the Things app's settings.");
  }
  return notes;
}

function finish(outcome: Outcome): void {
  if (outcome.problems.length > 0) throw new Error(outcome.problems.join("; "));
}

const agentFlag = {
  kind: "strings",
  usage: "an agent: claude-code or claude-desktop (repeatable; default: every agent found)",
  completes: agentIds,
} satisfies Flags[string];

const onlyFlag = {
  kind: "string",
  value: "part",
  usage: "only one part: mcp (the server) or skill (the guide for agents)",
  completes: parts,
} satisfies Flags[string];

const statusCommand = command({
  name: "status",
  use: "status",
  summary: "Report where the server and the skill are installed",
  examples: ["things3 setup status", "things3 setup status --json"],
  args: [0, 0],
  flags: { agent: agentFlag, only: onlyFlag },
  run: (call) => {
    const { host } = call.env;
    const selected = choose(agentsOf(host, ["mcp"]), {
      agents: call.flags.strings("agent"),
      only: call.flags.string("only"),
    });
    const reports = selected.agents.map((agent) => ({
      agent: agent.id,
      name: agent.name,
      found: agent.found,
      parts: selected.targetsOf(agent).map((target) => {
        const { state, detail } = target.inspect();
        return { part: target.part, state, detail };
      }),
    }));
    call.env.stdout(print({ action: "status", dryRun: false, reports, notes: [] }, call.format));
    return Promise.resolve();
  },
});

const removeCommand = command({
  name: "remove",
  use: "remove",
  summary: "Remove the server and the skill from agents",
  examples: ["things3 setup remove", "things3 setup remove --agent claude-desktop --dry-run"],
  args: [0, 0],
  flags: {
    agent: agentFlag,
    only: onlyFlag,
    force: {
      kind: "boolean",
      usage: "also remove a things3 entry or skill that setup did not write",
    },
    "dry-run": { kind: "boolean", usage: "print what would be removed without removing it" },
  },
  run: async (call) => {
    const selected = choose(agentsOf(call.env.host, ["mcp"]), {
      agents: call.flags.strings("agent"),
      only: call.flags.string("only"),
    });
    const dryRun = call.flags.boolean("dry-run");
    const outcome = await apply("remove", selected, call.flags.boolean("force"), dryRun);
    call.env.stdout(
      print({ action: "remove", dryRun, reports: outcome.reports, notes: [] }, call.format),
    );
    finish(outcome);
  },
});

/** Installs the MCP server and the skill into the agents on this machine. */
export const setupCommand = command({
  name: "setup",
  use: "setup",
  summary: "Install the MCP server and the skill into the AI agents on this machine",
  long: `setup registers "things3 mcp" as an MCP server and installs a skill that teaches
an agent the command line, in each agent it finds: Claude Code and Claude
Desktop. It can be run again at any time: a part that is already as it should be
is left alone, and an entry named things3 that setup did not write is kept
unless --force is given. The global --backend, --db, and --replica options are
passed on to the server it registers. It stores no credentials.`,
  group: "Agents",
  examples: [
    "things3 setup",
    "things3 setup --dry-run",
    "things3 setup --agent claude-code --only skill",
    "things3 setup --backend cloud --read-only",
    "things3 setup status",
    "things3 setup remove",
  ],
  args: [0, 0],
  flags: {
    agent: agentFlag,
    only: onlyFlag,
    "read-only": { kind: "boolean", usage: "register the server with the read tools only" },
    force: {
      kind: "boolean",
      usage: "replace a things3 entry or skill that setup did not write",
    },
    "dry-run": { kind: "boolean", usage: "print what would change without changing anything" },
  },
  subcommands: [statusCommand, removeCommand],
  run: async (call) => {
    const { host } = call.env;
    const server = serverWords(call.selection, host, call.flags.boolean("read-only"));
    const selected = choose(agentsOf(host, server), {
      agents: call.flags.strings("agent"),
      only: call.flags.string("only"),
    });
    const { agents } = selected;
    if (!agents.some((agent) => agent.found)) {
      throw new Error(
        `no agent was found: setup knows ${and.format(agents.map((agent) => agent.name))}. For another MCP client, register "${commandLine([...host.launcher.portable, ...server])}" as a stdio server; an agent with a shell can run "${commandLine([...host.launcher.portable, "guide"])}" instead.`,
      );
    }
    const dryRun = call.flags.boolean("dry-run");
    const outcome = await apply("setup", selected, call.flags.boolean("force"), dryRun);
    const notes = notesOf(agents, outcome.reports, server, host);
    call.env.stdout(
      print({ action: "setup", dryRun, reports: outcome.reports, notes }, call.format),
    );
    finish(outcome);
  },
});
