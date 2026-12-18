import type { Backend, WriteMode } from "../../../core/backend.ts";
import { checkGlobals, commands, globalFlags, toCliError } from "./commands.ts";
import type { Call, Environment, Opened, Selection } from "./commands.ts";
import { completionScript, shells } from "./completion.ts";
import { helpText, parse, switchesOf, UsageError } from "./parse.ts";
import type { Command, FlagValues } from "./parse.ts";
import { errorText } from "./render.ts";
import type { Format } from "./render.ts";

const program = "things3";

const helpCommand: Command<Call> = {
  name: "help",
  use: "help [command]",
  summary: "Help about any command",
  long: `Help provides help for any command in the application.
Simply type ${program} help [path to command] for full details.`,
  args: [0, 8],
  run: () => Promise.resolve(),
};

const completionCommand: Command<Call> = {
  name: "completion",
  use: "completion <shell>",
  summary: "Generate the autocompletion script for bash, zsh, or fish",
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

const root: Command<Call> = {
  name: program,
  use: program,
  summary: "Query and control Things 3 from the terminal",
  long: `things3 reads and writes Things 3: on a Mac through the app's database and its
URL scheme, or anywhere through Things Cloud. Its commands mirror the app's
sidebar views and interaction verbs.`,
  args: [0, 0],
  run: () => Promise.resolve(),
};

const tree: Command<Call> = { ...root, subcommands: [...commands, completionCommand, helpCommand] };

/** runCli runs one command line and resolves with its exit code: 2 for an ambiguous query, 1 for any other failure. */
export async function runCli(argv: readonly string[], env: Environment): Promise<number> {
  // Errors met while reading the command line come out in the format it asks for, as Go's did.
  const switches = switchesOf(argv, globalFlags);
  let format = formatOf((name) => switches.has(name));
  let opened: Opened | undefined;
  try {
    const parsed = parse(tree, globalFlags, argv);
    format = formatOf((name) => parsed.flags.boolean(name));
    const command = parsed.path.at(-1);
    if (command === helpCommand && !parsed.help) {
      const topic = pathOf(parsed.args);
      if (topic === undefined) {
        const names = parsed.args.map((name) => `\`${name}\``).join(" ");
        env.stdout(
          `Unknown help topic [${names}]\n${helpText(program, [tree], globalFlags, true)}`,
        );
      } else {
        env.stdout(helpText(program, topic, globalFlags));
      }
      return 0;
    }
    if (command === undefined || parsed.help || command === tree) {
      env.stdout(helpText(program, parsed.path, globalFlags));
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

function pathOf(names: readonly string[]): Command<Call>[] | undefined {
  const path: Command<Call>[] = [tree];
  for (const name of names) {
    const next = path.at(-1)?.subcommands?.find((command) => command.name === name);
    if (next === undefined) return undefined;
    path.push(next);
  }
  return path;
}

// Go printed text when both --json and --yaml were set, the error about them included.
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
    backend: optional(flags.string("backend")),
    db: optional(flags.string("db")),
    replica: optional(flags.string("replica")),
    writeMode,
  };
}

function optional(value: string): string | undefined {
  return value === "" ? undefined : value;
}
