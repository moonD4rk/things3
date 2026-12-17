import type { Backend, WriteMode } from "../../../core/backend.ts";
import { version } from "../../../core/version.ts";
import { checkGlobals, commands, globalFlags, toCliError } from "./commands.ts";
import type { Call, Environment, Opened, Selection } from "./commands.ts";
import { completionScript, shells } from "./completion.ts";
import { helpText, parse, switchesOf, unknownCommand, UsageError } from "./parse.ts";
import type { Command, FlagValues } from "./parse.ts";
import { errorText } from "./render.ts";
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
    const shell = shells.find((name) => name === call.args[0]);
    if (shell === undefined) {
      throw new UsageError(`unsupported shell "${call.args[0] ?? ""}": use bash, zsh, or fish`);
    }
    call.env.stdout(completionScript(shell, tree, globalFlags));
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
  flags: [{ name: "version", short: "v", kind: "boolean", usage: "show the version" }],
  subcommands: [...commands, completionCommand, helpCommand],
  run: () => Promise.resolve(),
};

/** Runs one command line and resolves with its exit code: 2 for an ambiguous query, 1 for any other failure. */
export async function runCli(argv: readonly string[], env: Environment): Promise<number> {
  // A command line that fails to parse still has its errors printed in the format it asks for.
  const switches = switchesOf(argv, globalFlags);
  let format = formatOf((name) => switches.has(name));
  let opened: Opened | undefined;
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
          opened = env.open(selection);
          await opened.backend.prepare();
          return opened.backend;
        })();
        return ready;
      },
    };
    await command.run(call);
    return 0;
  } catch (error) {
    const failure = toCliError(error);
    env.stderr(errorText(failure, format));
    return failure.exitCode;
  } finally {
    opened?.close();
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
    backend: nonBlank(flags.string("backend")),
    db: nonBlank(flags.string("db")),
    replica: nonBlank(flags.string("replica")),
    writeMode,
  };
}

function nonBlank(value: string | undefined): string | undefined {
  return value === "" ? undefined : value;
}
