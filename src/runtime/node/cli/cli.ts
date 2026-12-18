import type { Backend, WriteMode } from "../../../core/backend.ts";
import { emptyToUndefined } from "../../../core/text.ts";
import { version } from "../../../core/version.ts";
import { commands } from "./commands.ts";
import { completionScript, shells } from "./completion.ts";
import { checkGlobals, globalFlags } from "./context.ts";
import type { Call, Environment, Selection } from "./context.ts";
import { agentGuide } from "./guide.ts";
import { commandLine } from "./host.ts";
import { helpText, parse, switchesOf, unknownCommand, UsageError } from "./parse.ts";
import type { Command, FlagValues } from "./parse.ts";
import { errorText, exitCodeOf } from "./render.ts";
import type { Format } from "./render.ts";

const program = "things3";

const helpCommand: Command<Call> = {
  name: "help",
  use: "help [command]",
  summary: "Show help for a command",
  args: [0, 8],
  run: () => Promise.resolve(),
};

const completionCommand: Command<Call> = {
  name: "completion",
  use: "completion <shell>",
  summary: "Print a shell completion script for bash, zsh, or fish",
  examples: [
    "source <(things3 completion zsh)",
    "things3 completion bash > /usr/local/etc/bash_completion.d/things3",
    "things3 completion fish > ~/.config/fish/completions/things3.fish",
  ],
  args: [1, 1],
  run: (call) => {
    const [name = ""] = call.args;
    const shell = shells.find((candidate) => candidate === name);
    if (shell === undefined) {
      throw new UsageError(`unsupported shell "${name}": use bash, zsh, or fish`);
    }
    call.env.stdout(completionScript(shell, tree, globalFlags));
    return Promise.resolve();
  },
};

const guideCommand: Command<Call> = {
  name: "guide",
  use: "guide",
  summary: "Print the guide an AI agent reads before it uses this command line",
  long: `guide prints, for an AI agent, the rules of this command line and every command
with its options. The skill that "things3 setup" installs sends an agent here, so
the guide always describes the installed version.`,
  group: "Agents",
  examples: ["things3 guide"],
  args: [0, 0],
  run: (call) => {
    const started = commandLine(call.env.host.launcher.portable);
    call.env.stdout(agentGuide(tree, globalFlags, started, version));
    return Promise.resolve();
  },
};

const tree: Command<Call> = {
  name: program,
  use: program,
  summary: "Query and control Things 3 from the terminal",
  long: `things3 reads and writes Things 3: on a Mac through the app's database and its
URL scheme, or anywhere through Things Cloud. Its commands mirror the app's
sidebar views and interaction verbs.`,
  args: [0, 0],
  flags: { version: { short: "v", kind: "boolean", usage: "show the version" } },
  subcommands: [...commands, guideCommand, completionCommand, helpCommand],
  run: () => Promise.resolve(),
};

/** Runs one command line and resolves with its exit code: 2 for an ambiguous query, 1 for any other failure. */
export async function runCli(argv: readonly string[], env: Environment): Promise<number> {
  // A command line that fails to parse still has its errors printed in the format it asks for.
  const switches = switchesOf(argv, globalFlags);
  let format = formatOf((name) => switches.has(name));
  using opened = new DisposableStack();
  try {
    const parsed = parse(tree, globalFlags, argv);
    format = formatOf((name) => parsed.flags.boolean(name));
    const command = parsed.path.at(-1);
    if (command === tree && parsed.flags.boolean("version")) {
      env.stdout(`${version}\n`);
      return 0;
    }
    if (command === helpCommand && !parsed.help) {
      env.stdout(helpText(topicOf(parsed.args), globalFlags));
      return 0;
    }
    if (command === undefined || parsed.help || command === tree) {
      env.stdout(helpText(parsed.path, globalFlags));
      return 0;
    }
    checkGlobals(parsed.flags);
    const selection = selectionOf(parsed.flags);
    let ready: Promise<Backend> | undefined;
    const call: Call = {
      args: parsed.args,
      flags: parsed.flags,
      format,
      env,
      selection,
      backend: () => {
        ready ??= (async () => {
          const { backend } = opened.use(env.open(selection));
          await backend.prepare();
          return backend;
        })();
        return ready;
      },
    };
    await command.run(call);
    return 0;
  } catch (error) {
    env.stderr(errorText(error, format));
    return exitCodeOf(error);
  }
}

function topicOf(names: readonly string[]): Command<Call>[] {
  const path = [tree];
  let current = tree;
  for (const name of names) {
    const next = current.subcommands?.find((command) => command.name === name);
    if (next === undefined) throw unknownCommand(name, current);
    path.push(next);
    current = next;
  }
  return path;
}

// Conflicting formats are a usage error, and that error is printed as text.
function formatOf(on: (name: string) => boolean): Format {
  if (on("json") && on("yaml")) return "text";
  if (on("json")) return "json";
  if (on("yaml")) return "yaml";
  return "text";
}

function selectionOf(flags: FlagValues): Selection {
  let writeMode: WriteMode = "verify";
  if (flags.boolean("dry-run")) writeMode = "preview";
  else if (flags.boolean("no-verify")) writeMode = "send";
  return {
    backend: emptyToUndefined(flags.string("backend")),
    db: emptyToUndefined(flags.string("db")),
    replica: emptyToUndefined(flags.string("replica")),
    writeMode,
  };
}
