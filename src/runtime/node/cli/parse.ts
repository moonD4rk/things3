import { parseArgs } from "node:util";

/** Thrown for a command line that cannot be run as given. */
export class UsageError extends Error {
  override name = "UsageError";
}

/** How a flag takes its value: not at all, once, repeatedly, or as a whole number. */
export type FlagKind = "boolean" | "string" | "strings" | "integer";

/** One option of a command; its key among the command's flags is its name. */
export interface Flag {
  readonly short?: string;
  readonly kind: FlagKind;
  readonly usage: string;
  /** Names the value in help, as in `--to <destination>`; the kind or the name supplies one otherwise. */
  readonly value?: string;
  /** The value a command uses when the flag is absent, stated in help. */
  readonly fallback?: number | string;
  /** What shell completion offers as the value: file paths or a fixed list of words. */
  readonly completes?: "path" | readonly string[];
}

/** The options of a command by name, in help order. */
export type Flags = Readonly<Record<string, Flag>>;

/** An option with its name. */
export interface NamedFlag extends Flag {
  readonly name: string;
}

/** Lists the options of a command in help order. */
export function flagList(flags: Flags | undefined): NamedFlag[] {
  return Object.entries(flags ?? {}).map(([name, flag]) => Object.assign({ name }, flag));
}

type NamesOf<F extends Flags, K extends FlagKind> = {
  readonly [N in keyof F & string]: F[N]["kind"] extends K ? N : never;
}[keyof F & string];

/** The flags of a command line, read by the names and kinds a command declares. */
export interface FlagReader<F extends Flags> {
  /** Whether the flag was given at all. */
  has(name: keyof F & string): boolean;
  /** The flag's value, as given. */
  string(name: NamesOf<F, "string">): string | undefined;
  /** Whether a switch was given. */
  boolean(name: NamesOf<F, "boolean">): boolean;
  /** The non-empty values of a repeatable flag, in order. */
  strings(name: NamesOf<F, "strings">): readonly string[];
  /** A whole-number flag's value. */
  integer(name: NamesOf<F, "integer">): number | undefined;
}

/** A heading of the root help. */
export type Group = "Views" | "Collections" | "Lookup" | "Actions" | "Agents";

/** The headings of the root help, in order. */
export const groups: readonly Group[] = ["Views", "Collections", "Lookup", "Actions", "Agents"];

/** One command; `run` receives the call once its arguments and flags are valid. */
export interface Command<Call> {
  readonly name: string;
  /** The synopsis after the program name, such as `add <title>`. */
  readonly use: string;
  readonly summary: string;
  readonly long?: string;
  readonly group?: Group;
  readonly examples?: readonly string[];
  readonly args: readonly [min: number, max: number];
  readonly flags?: Flags;
  /** Sets of flags of which at most one may be given. */
  readonly exclusive?: readonly (readonly string[])[];
  readonly required?: readonly string[];
  readonly subcommands?: readonly Command<Call>[];
  readonly run: (call: Call) => Promise<void>;
}

/** The flags given on one command line, by any name. */
export class FlagValues implements FlagReader<Flags> {
  readonly #values = new Map<string, string>();
  readonly #lists = new Map<string, string[]>();
  readonly #switches = new Set<string>();

  /** Whether the flag was given at all. */
  has(name: string): boolean {
    return this.#values.has(name) || this.#lists.has(name) || this.#switches.has(name);
  }

  /** The flag's value, as given. */
  string(name: string): string | undefined {
    return this.#values.get(name);
  }

  /** Whether a switch was given. */
  boolean(name: string): boolean {
    return this.#switches.has(name);
  }

  /** The non-empty values of a repeatable flag, in order. */
  strings(name: string): readonly string[] {
    return (this.#lists.get(name) ?? []).filter((value) => value !== "");
  }

  /** A whole-number flag's value. */
  integer(name: string): number | undefined {
    const value = this.#values.get(name);
    return value === undefined ? undefined : Number(value);
  }

  /** Records one occurrence of a flag; a later value of a single-valued flag replaces an earlier one. */
  add(flag: NamedFlag, value: string | undefined): void {
    if (flag.kind === "boolean") this.#switches.add(flag.name);
    else if (flag.kind === "strings") {
      this.#lists.set(flag.name, [...(this.#lists.get(flag.name) ?? []), value ?? ""]);
    } else this.#values.set(flag.name, value ?? "");
  }
}

/** A command line matched to its command. */
export interface Parsed<Call> {
  /** The command and its parents, root first. */
  readonly path: readonly Command<Call>[];
  readonly args: readonly string[];
  readonly flags: FlagValues;
  readonly help: boolean;
}

/** Matches a command line to a command of root and checks its arguments and flags. */
export function parse<Call>(
  root: Command<Call>,
  globals: Flags,
  argv: readonly string[],
): Parsed<Call> {
  const path = [root];
  let command = root;
  let args = [...argv];
  for (
    let step = subcommandOf(command, args, globals);
    step !== undefined;
    step = subcommandOf(command, args, globals)
  ) {
    args = args.toSpliced(step.index, 1);
    command = step.command;
    path.push(command);
  }
  const known = [...flagList(globals), ...flagList(command.flags)];
  const flags = new FlagValues();
  const positionals: string[] = [];
  for (const token of tokensOf(args, known)) {
    if (token.kind === "positional") positionals.push(token.value);
    if (token.kind !== "option") continue;
    const flag = known.find((entry) => entry.name === token.name);
    if (flag === undefined) throw unknownOption(token.rawName, known);
    flags.add(flag, valueOf(flag, token.rawName, token.value));
  }
  const help = flags.boolean("help");
  if (help && command === root && positionals.length > 0) {
    throw unknownCommand(positionals[0] ?? "", root);
  }
  if (!help) check(path, command, flags, positionals);
  return { path, args: positionals, flags, help };
}

/** The switches among flags that a command line turns on, read leniently so it works before parsing. */
export function switchesOf(argv: readonly string[], flags: Flags): Set<string> {
  const known = flagList(flags);
  const switches = new Set(
    known.filter((flag) => flag.kind === "boolean").map((flag) => flag.name),
  );
  return new Set(
    tokensOf(argv, known).flatMap((token) =>
      token.kind === "option" && token.value === undefined && switches.has(token.name)
        ? [token.name]
        : [],
    ),
  );
}

/** The error for a name that is not a command of parent, suggesting close ones. */
export function unknownCommand<Call>(name: string, parent: Command<Call>): UsageError {
  const close = (parent.subcommands ?? [])
    .map((command) => command.name)
    .filter((candidate) => resembles(name, candidate))
    .map((candidate) => `"${candidate}"`);
  return new UsageError(`unknown command "${name}"${suggestion(close)}`);
}

/** The error for flags given together that exclude one another. */
export function conflictError(names: readonly string[]): UsageError {
  return new UsageError(`${and.format(names.map((name) => `--${name}`))} cannot be used together`);
}

interface OptionConfig {
  type: "string" | "boolean";
  short?: string;
  multiple?: boolean;
}

function tokensOf(args: readonly string[], flags: readonly NamedFlag[]) {
  const options: Record<string, OptionConfig> = Object.fromEntries(
    flags.map((flag) => [
      flag.name,
      {
        type: flag.kind === "boolean" ? "boolean" : "string",
        ...(flag.short === undefined ? {} : { short: flag.short }),
        ...(flag.kind === "strings" ? { multiple: true } : {}),
      },
    ]),
  );
  // Lenient parsing yields every token, so unknown options and missing values get messages of our own.
  return parseArgs({
    args: [...args],
    options,
    strict: false,
    allowPositionals: true,
    tokens: true,
  }).tokens;
}

function subcommandOf<Call>(
  command: Command<Call>,
  args: readonly string[],
  globals: Flags,
): { command: Command<Call>; index: number } | undefined {
  const first = tokensOf(args, [...flagList(globals), ...flagList(command.flags)]).find(
    (token) => token.kind !== "option",
  );
  if (first?.kind !== "positional") return undefined;
  const next = command.subcommands?.find((entry) => entry.name === first.value);
  return next === undefined ? undefined : { command: next, index: first.index };
}

function valueOf(flag: NamedFlag, written: string, value: string | undefined): string | undefined {
  if (flag.kind === "boolean") {
    if (value !== undefined) throw new UsageError(`${written} takes no value`);
    return undefined;
  }
  if (value === undefined) throw new UsageError(`${optionLabel(flag)} needs a value`);
  if (flag.kind === "integer" && !/^-?\d+$/u.test(value)) {
    throw new UsageError(`${optionLabel(flag)} needs a whole number, not "${value}"`);
  }
  return value;
}

function check<Call>(
  path: readonly Command<Call>[],
  command: Command<Call>,
  flags: FlagValues,
  positionals: readonly string[],
): void {
  const [min, max] = command.args;
  const names = path.map((entry) => entry.name).join(" ");
  if (positionals.length > max && max === 0) {
    if (command.subcommands !== undefined) throw unknownCommand(positionals[0] ?? "", command);
    throw new UsageError(`${names} takes no arguments`);
  }
  if (positionals.length < min || positionals.length > max) {
    throw new UsageError(
      `${names} expects ${arity(min, max)}, got ${positionals.length}; usage: ${synopsis(path)}`,
    );
  }
  for (const set of command.exclusive ?? []) {
    const given = set.filter((name) => flags.has(name));
    if (given.length > 1) throw conflictError(given);
  }
  const missing = (command.required ?? []).filter((name) => !flags.has(name));
  if (missing.length > 0) {
    throw new UsageError(`${names} needs ${and.format(missing.map((name) => `--${name}`))}`);
  }
}

function arity(min: number, max: number): string {
  if (min === max) return `${min} ${argumentNoun(min)}`;
  if (min === 0) return `at most ${max} ${argumentNoun(max)}`;
  return `${min} to ${max} arguments`;
}

function argumentNoun(count: number): string {
  return count === 1 ? "argument" : "arguments";
}

function unknownOption(written: string, flags: readonly NamedFlag[]): UsageError {
  const close = written.startsWith("--")
    ? flags.map((flag) => `--${flag.name}`).filter((name) => resembles(written, name))
    : [];
  return new UsageError(`unknown option ${written}${suggestion(close)}`);
}

const and = new Intl.ListFormat("en", { type: "conjunction" });
const or = new Intl.ListFormat("en", { type: "disjunction" });

function suggestion(close: readonly string[]): string {
  return close.length === 0 ? "" : `; did you mean ${or.format(close)}?`;
}

function resembles(typed: string, name: string): boolean {
  const a = typed.toLowerCase();
  const b = name.toLowerCase();
  return b.startsWith(a) || editDistance(a, b) <= 2;
}

function editDistance(a: string, b: string): number {
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i += 1) {
    const current = [i];
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a.charAt(i - 1) === b.charAt(j - 1) ? 0 : 1;
      current.push(
        Math.min((previous[j] ?? 0) + 1, (current[j - 1] ?? 0) + 1, (previous[j - 1] ?? 0) + cost),
      );
    }
    previous = current;
  }
  return previous[b.length] ?? 0;
}

function optionLabel(flag: NamedFlag): string {
  return flag.short === undefined ? `--${flag.name}` : `-${flag.short}, --${flag.name}`;
}

function synopsis<Call>(path: readonly Command<Call>[]): string {
  const [root, ...rest] = path;
  const command = rest.at(-1);
  if (root === undefined || command === undefined) return `${root?.name ?? ""} <command> [options]`;
  return [
    root.name,
    ...rest.slice(0, -1).map((entry) => entry.name),
    command.use,
    "[options]",
  ].join(" ");
}

/** Renders the help of the last command of a path. */
export function helpText<Call>(path: readonly Command<Call>[], globals: Flags): string {
  const command = path.at(-1);
  if (command === undefined) return "";
  const isRoot = path.length === 1;
  const names = path.map((entry) => entry.name).join(" ");
  const children = command.subcommands ?? [];
  const width = Math.max(0, ...children.map((child) => child.name.length));
  const rows = (members: readonly Command<Call>[]): string[] =>
    members.map((child) => `  ${child.name.padEnd(width)}  ${child.summary}`);
  const sections: string[][] = [[command.long ?? command.summary], [`Usage: ${synopsis(path)}`]];
  if (isRoot) {
    for (const group of groups) {
      const members = children.filter((child) => child.group === group);
      if (members.length > 0) sections.push([`${group}:`, ...rows(members)]);
    }
    const others = children.filter((child) => child.group === undefined);
    if (others.length > 0) sections.push(["Other commands:", ...rows(others)]);
  } else if (children.length > 0) {
    sections.push(["Commands:", ...rows(children)]);
  }
  if (command.examples !== undefined && command.examples.length > 0) {
    sections.push(["Examples:", ...command.examples.map((example) => `  ${example}`)]);
  }
  const own = flagList(command.flags);
  if (isRoot) {
    sections.push(["Options:", ...flagRows([...flagList(globals), ...own])]);
  } else {
    if (own.length > 0) sections.push(["Options:", ...flagRows(own)]);
    sections.push(["Global options:", ...flagRows(flagList(globals))]);
  }
  if (children.length > 0) {
    sections.push([`Run "${names} <command> --help" for the options of a command.`]);
  }
  return `${sections.map((lines) => lines.join("\n")).join("\n\n")}\n`;
}

/** Renders options as the aligned rows of a help text. */
export function flagRows(flags: readonly NamedFlag[]): string[] {
  const rows = flags.map((flag) => ({
    left: `${flag.short === undefined ? "    " : `-${flag.short}, `}--${flag.name}${
      flag.kind === "boolean" ? "" : ` <${placeholder(flag)}>`
    }`,
    right: flag.fallback === undefined ? flag.usage : `${flag.usage} (default: ${flag.fallback})`,
  }));
  const width = Math.max(0, ...rows.map((row) => row.left.length));
  return rows.map((row) => `  ${row.left.padEnd(width)}  ${row.right}`);
}

function placeholder(flag: NamedFlag): string {
  if (flag.value !== undefined) return flag.value;
  if (flag.kind === "integer") return "n";
  if (flag.completes === "path") return "path";
  return flag.name.split("-").at(-1) ?? flag.name;
}
