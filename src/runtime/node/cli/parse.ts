import { parseArgs } from "node:util";

/** UsageError is a command line that cannot be run as given; it exits 1, as Cobra's did. */
export class UsageError extends Error {}

/** FlagKind is how a flag takes its value: none, one, a repeatable one, or a whole number. */
export type FlagKind = "boolean" | "string" | "strings" | "integer";

/** Flag declares one flag of a command. */
export interface Flag {
  readonly name: string;
  readonly short?: string;
  readonly kind: FlagKind;
  readonly usage: string;
  /** value names the flag's value in help, such as N or PATH. */
  readonly value?: string;
  /** fallback is what the command uses when the flag is not given, which help states as Cobra did. */
  readonly fallback?: number | string;
  /** completes is what shell completion offers as the flag's value: file paths or a list of words. */
  readonly completes?: "path" | readonly string[];
}

/** Group is a heading of the root help, which lists commands as the Go CLI did. */
export type Group = "Views" | "Collections" | "Lookup" | "Actions";

/** groups are the headings of the root help, in order. */
export const groups: readonly Group[] = ["Views", "Collections", "Lookup", "Actions"];

/** Command declares one command; run receives the call once its arguments and flags are valid. */
export interface Command<Call> {
  readonly name: string;
  /** use is the command's synopsis after the program name, such as "add <title>". */
  readonly use: string;
  readonly summary: string;
  readonly long?: string;
  readonly group?: Group;
  readonly examples?: readonly string[];
  readonly args: readonly [min: number, max: number];
  readonly flags?: readonly Flag[];
  /** exclusive lists sets of flags of which at most one may be given. */
  readonly exclusive?: readonly (readonly string[])[];
  readonly required?: readonly string[];
  readonly subcommands?: readonly Command<Call>[];
  readonly run: (call: Call) => Promise<void>;
}

/** FlagValues are the flags of one command line, as given. */
export class FlagValues {
  readonly #given: ReadonlyMap<string, string | boolean | readonly string[]>;

  constructor(given: ReadonlyMap<string, string | boolean | readonly string[]>) {
    this.#given = given;
  }

  /** has reports whether the flag was given at all. */
  has(name: string): boolean {
    return this.#given.has(name);
  }

  /** string returns the flag's value, or fallback when it was not given. */
  string(name: string, fallback = ""): string {
    const value = this.#given.get(name);
    return typeof value === "string" ? value : fallback;
  }

  /** boolean reports whether a switch was given. */
  boolean(name: string): boolean {
    return this.#given.get(name) === true;
  }

  /** strings returns every value of a repeatable flag, in order; a lone empty value is none, as pflag read it. */
  strings(name: string): readonly string[] {
    const value = this.#given.get(name);
    const values = Array.isArray(value) ? value.filter((entry) => typeof entry === "string") : [];
    return values.length === 1 && values[0] === "" ? [] : values;
  }

  /** integer returns a whole-number flag's value, or fallback when it was not given. */
  integer(name: string, fallback: number): number {
    const value = this.#given.get(name);
    return typeof value === "string" ? Number(value) : fallback;
  }
}

/** Parsed is a command line matched to its command. */
export interface Parsed<Call> {
  /** path is the command and its parents, root first. */
  readonly path: readonly Command<Call>[];
  readonly args: readonly string[];
  readonly flags: FlagValues;
  readonly help: boolean;
}

/** parse matches a command line to a command of root and checks its arguments and flags. */
export function parse<Call>(
  root: Command<Call>,
  globals: readonly Flag[],
  argv: readonly string[],
): Parsed<Call> {
  const path: Command<Call>[] = [root];
  const rest = [...argv];
  for (;;) {
    const current = path.at(-1) ?? root;
    const index = commandIndex(rest, globals, current.flags ?? []);
    const name = index === undefined ? undefined : rest[index];
    const next = current.subcommands?.find((command) => command.name === name);
    if (index === undefined || next === undefined) break;
    rest.splice(index, 1);
    path.push(next);
  }
  const command = path.at(-1) ?? root;
  const flags = [...globals, ...(command.flags ?? [])];
  const normalized = normalize(rest, flags, true);
  const options: Record<
    string,
    { type: "string" | "boolean"; short?: string; multiple?: boolean }
  > = {};
  for (const flag of flags) {
    options[flag.name] = {
      type: flag.kind === "boolean" ? "boolean" : "string",
      ...(flag.short === undefined ? {} : { short: flag.short }),
      ...(flag.kind === "strings" ? { multiple: true } : {}),
    };
  }
  const { values, positionals } = run(() =>
    parseArgs({ args: normalized, options, strict: true, allowPositionals: true }),
  );
  const given = new Map<string, string | boolean | readonly string[]>();
  for (const flag of flags) {
    const value = values[flag.name];
    if (value === undefined) continue;
    if (flag.kind === "integer" && typeof value === "string" && !/^[+-]?\d+$/u.test(value)) {
      throw new UsageError(
        `invalid argument "${value}" for "${flagLabel(flag)}" flag: must be an integer`,
      );
    }
    given.set(flag.name, Array.isArray(value) ? value.map(String) : value);
  }
  const help = given.get("help") === true;
  if (help && path.length === 1 && positionals.length > 0) {
    throw unknownCommand(positionals[0] ?? "", path);
  }
  if (!help) check(command, given, positionals, path);
  return { path, args: positionals, flags: new FlagValues(given), help };
}

/** switchesOf lists the switches among flags that a command line turns on, reading it leniently. */
export function switchesOf(argv: readonly string[], flags: readonly Flag[]): Set<string> {
  const on = new Set<string>();
  for (const token of normalize(argv, flags, false)) {
    if (token === "--") break;
    const name = token.startsWith("--") ? token.slice(2) : "";
    if (flags.some((flag) => flag.kind === "boolean" && flag.name === name)) on.add(name);
  }
  return on;
}

// pflag's forms become ones parseArgs reads: -n=3, --all=true, and a value after its flag that starts with a dash.
function normalize(argv: readonly string[], flags: readonly Flag[], strict: boolean): string[] {
  const out: string[] = [];
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index] ?? "";
    if (token === "--") {
      out.push(...argv.slice(index));
      break;
    }
    if (!token.startsWith("-") || token === "-") {
      out.push(token);
      continue;
    }
    const next = argv[index + 1];
    const taken = token.startsWith("--")
      ? longForm(token, next, flags, strict, out)
      : shortForm(token, next, flags, strict, out);
    if (taken) index += 1;
  }
  return out;
}

function longForm(
  token: string,
  next: string | undefined,
  flags: readonly Flag[],
  strict: boolean,
  out: string[],
): boolean {
  const equals = token.indexOf("=");
  const name = token.slice(2, equals === -1 ? undefined : equals);
  const value = equals === -1 ? undefined : token.slice(equals + 1);
  const flag = flags.find((entry) => entry.name === name);
  if (flag === undefined) {
    if (strict) throw new UsageError(`unknown flag: --${name}`);
    return false;
  }
  return take(flag, value, next, `--${name}`, strict, out);
}

function shortForm(
  token: string,
  next: string | undefined,
  flags: readonly Flag[],
  strict: boolean,
  out: string[],
): boolean {
  for (let at = 1; at < token.length; at += 1) {
    const letter = token[at] ?? "";
    const flag = flags.find((entry) => entry.short === letter);
    if (flag === undefined) {
      if (strict) throw new UsageError(`unknown shorthand flag: '${letter}' in ${token}`);
      return false;
    }
    const rest = token.slice(at + 1);
    if (flag.kind === "boolean" && !rest.startsWith("=")) {
      out.push(`--${flag.name}`);
      continue;
    }
    const value = rest === "" ? undefined : rest.replace(/^=/u, "");
    return take(flag, value, next, `'${letter}' in ${token}`, strict, out);
  }
  return false;
}

// take writes one flag in the --name=value form and reports whether it consumed the next argument.
function take(
  flag: Flag,
  value: string | undefined,
  next: string | undefined,
  written: string,
  strict: boolean,
  out: string[],
): boolean {
  if (flag.kind === "boolean") {
    const on = value === undefined ? true : truth(value);
    if (on === undefined && strict) {
      throw new UsageError(
        `invalid argument "${value ?? ""}" for "${flagLabel(flag)}" flag: must be true or false`,
      );
    }
    if (on === true) out.push(`--${flag.name}`);
    return false;
  }
  if (value !== undefined) {
    out.push(`--${flag.name}=${value}`);
    return false;
  }
  if (next === undefined) {
    if (strict) throw new UsageError(`flag needs an argument: ${written}`);
    return false;
  }
  out.push(`--${flag.name}=${next}`);
  return true;
}

function truth(value: string): boolean | undefined {
  if (["1", "t", "T", "true", "TRUE", "True"].includes(value)) return true;
  if (["0", "f", "F", "false", "FALSE", "False"].includes(value)) return false;
  return undefined;
}

function flagLabel(flag: Flag): string {
  return flag.short === undefined ? `--${flag.name}` : `-${flag.short}, --${flag.name}`;
}

function unknownCommand<Call>(name: string, path: readonly Command<Call>[]): UsageError {
  const parent = path.at(-1);
  const names = path.map((entry) => entry.name).join(" ");
  const close = (parent?.subcommands ?? [])
    .filter((command) => command.name !== "help")
    .map((command) => command.name)
    .filter((candidate) => resembles(name, candidate));
  const suggestion =
    close.length === 0 ? "" : `\n\nDid you mean this?\n${close.map((c) => `\t${c}\n`).join("")}`;
  return new UsageError(`unknown command "${name}" for "${names}"${suggestion}`);
}

// Cobra suggests a command within two edits of what was typed, or one that starts with it.
function resembles(typed: string, name: string): boolean {
  const a = typed.toLowerCase();
  const b = name.toLowerCase();
  return b.startsWith(a) || distance(a, b) <= 2;
}

function distance(a: string, b: string): number {
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i += 1) {
    const current = [i];
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      current.push(
        Math.min((previous[j] ?? 0) + 1, (current[j - 1] ?? 0) + 1, (previous[j - 1] ?? 0) + cost),
      );
    }
    previous = current;
  }
  return previous[b.length] ?? 0;
}

function check<Call>(
  command: Command<Call>,
  given: ReadonlyMap<string, unknown>,
  positionals: readonly string[],
  path: readonly Command<Call>[],
): void {
  const [min, max] = command.args;
  if (positionals.length > max && max === 0) throw unknownCommand(positionals[0] ?? "", path);
  if (positionals.length < min || positionals.length > max) {
    throw new UsageError(argCountMessage(min, max, positionals.length));
  }
  // Cobra checks the groups in the order of their names, so the first conflict reported is the same.
  const exclusive = (command.exclusive ?? []).toSorted((a, b) =>
    a.join(" ") < b.join(" ") ? -1 : 1,
  );
  for (const set of exclusive) {
    const present = set.filter((name) => given.has(name));
    if (present.length > 1) {
      throw new UsageError(
        `if any flags in the group [${set.join(" ")}] are set none of the others can be; [${present.toSorted().join(" ")}] were all set`,
      );
    }
  }
  const missing = (command.required ?? []).filter((name) => !given.has(name)).toSorted();
  if (missing.length > 0) {
    throw new UsageError(
      `required flag(s) ${missing.map((name) => `"${name}"`).join(", ")} not set`,
    );
  }
}

function argCountMessage(min: number, max: number, received: number): string {
  if (min === max) return `accepts ${min} arg(s), received ${received}`;
  if (min === 0) return `accepts at most ${max} arg(s), received ${received}`;
  return `accepts between ${min} and ${max} arg(s), received ${received}`;
}

// The first positional is the next command name; flags that take a value hide the word after them.
function commandIndex(
  argv: readonly string[],
  globals: readonly Flag[],
  local: readonly Flag[],
): number | undefined {
  const takesValue = new Set<string>();
  for (const flag of [...globals, ...local]) {
    if (flag.kind === "boolean") continue;
    takesValue.add(`--${flag.name}`);
    if (flag.short !== undefined) takesValue.add(`-${flag.short}`);
  }
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index] ?? "";
    if (token === "--") return undefined;
    if (!token.startsWith("-") || token === "-") return index;
    if (takesValue.has(token)) index += 1;
  }
  return undefined;
}

function run<T>(attempt: () => T): T {
  try {
    return attempt();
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

/** helpText renders the help of a command as Cobra laid it out; usage alone leaves out the description. */
export function helpText<Call>(
  program: string,
  path: readonly Command<Call>[],
  globals: readonly Flag[],
  usage = false,
): string {
  const command = path.at(-1);
  if (command === undefined) return "";
  const isRoot = path.length === 1;
  const names = [program, ...path.slice(1).map((entry) => entry.name)].join(" ");
  const children = command.subcommands ?? [];
  const lines: string[] = usage ? ["Usage:"] : [command.long ?? command.summary, "", "Usage:"];
  if (!isRoot) {
    lines.push(
      `  ${[program, ...path.slice(1, -1).map((entry) => entry.name), command.use].join(" ")} [flags]`,
    );
  }
  if (children.length > 0) lines.push(`  ${names} [command]`);
  if (command.examples !== undefined && command.examples.length > 0) {
    lines.push("", "Examples:", ...command.examples.map((example) => `  ${example}`));
  }
  if (children.length > 0) {
    const width = Math.max(...children.map((child) => child.name.length));
    const row = (child: Command<Call>): string =>
      `  ${child.name.padEnd(width)}   ${child.summary}`;
    for (const group of groups) {
      const members = children.filter((child) => child.group === group);
      if (members.length > 0) lines.push("", `${group}:`, ...members.map(row));
    }
    const others = children.filter((child) => child.group === undefined);
    if (others.length > 0) {
      lines.push("", isRoot ? "Additional Commands:" : "Available Commands:", ...others.map(row));
    }
  }
  if (isRoot) {
    lines.push("", "Flags:", ...flagRows(globals));
  } else {
    lines.push("", "Flags:", ...flagRows([...(command.flags ?? []), helpFlag(command.name)]));
    lines.push("", "Global Flags:", ...flagRows(globals.filter((flag) => flag.name !== "help")));
  }
  if (children.length > 0) {
    lines.push("", `Use "${names} [command] --help" for more information about a command.`);
  }
  return `${lines.join("\n")}\n`;
}

function helpFlag(name: string): Flag {
  return { name: "help", short: "h", kind: "boolean", usage: `help for ${name}` };
}

function flagRows(flags: readonly Flag[]): string[] {
  const sorted = flags.toSorted((a, b) => (a.name < b.name ? -1 : 1));
  const left = sorted.map((flag) => {
    const short = flag.short === undefined ? "    " : `-${flag.short}, `;
    const value =
      flag.kind === "boolean" ? "[=true|false]" : ` ${flag.value ?? valueName(flag.kind)}`;
    return `  ${short}--${flag.name}${value}`;
  });
  const width = Math.max(0, ...left.map((entry) => entry.length));
  return sorted.map(
    (flag, index) => `${(left[index] ?? "").padEnd(width)}   ${flag.usage}${fallbackText(flag)}`,
  );
}

function fallbackText(flag: Flag): string {
  if (typeof flag.fallback === "number") return ` (default ${String(flag.fallback)})`;
  if (typeof flag.fallback === "string") return ` (default ${JSON.stringify(flag.fallback)})`;
  return "";
}

function valueName(kind: FlagKind): string {
  if (kind === "integer") return "int";
  if (kind === "strings") return "stringArray";
  return "string";
}
