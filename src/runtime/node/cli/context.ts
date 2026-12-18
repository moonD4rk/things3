import type { Backend, WriteMode } from "../../../core/backend.ts";
import type { LogLevel } from "../logger.ts";
import type { Host } from "./host.ts";
import { sortKeys } from "./list.ts";
import type { Command, FlagReader, Flags, FlagValues } from "./parse.ts";
import { conflictError, UsageError } from "./parse.ts";
import type { Format } from "./render.ts";

/** The backend the global flags select, and how far its writer carries a change. */
export interface Selection {
  readonly backend: string | undefined;
  readonly db: string | undefined;
  readonly replica: string | undefined;
  readonly writeMode: WriteMode;
}

/** A backend with what must be closed when the command ends. */
export interface Opened extends Disposable {
  readonly backend: Backend;
}

/** The flags of the mcp command. */
export interface ServeOptions {
  readonly readOnly: boolean;
  readonly maxLimit: number;
  readonly logLevel: LogLevel;
}

/** What the command line reaches outside the core: its streams, its backends, and its machine. */
export interface Environment {
  readonly stdout: (text: string) => void;
  readonly stderr: (text: string) => void;
  /** Opens the backend a selection names; it throws UsageError for a selection it cannot serve. */
  readonly open: (selection: Selection) => Opened;
  /** Runs the MCP server over standard input and output until its client goes away. */
  readonly serve: (selection: Selection, options: ServeOptions) => Promise<void>;
  /** The machine setup installs into. */
  readonly host: Host;
}

/** Accepted by every command; the list flags are honored by the list commands only. */
export const globalFlags = {
  text: { kind: "boolean", usage: "output as plain text (default)" },
  json: { short: "j", kind: "boolean", usage: "output as JSON" },
  yaml: { short: "y", kind: "boolean", usage: "output as YAML" },
  limit: { short: "n", kind: "integer", usage: "max items to display (0 = unlimited)" },
  db: { kind: "string", usage: "Things database path (overrides THINGSDB)", completes: "path" },
  backend: {
    kind: "string",
    usage:
      "local (this Mac's Things database) or cloud (a Things Cloud replica); overrides THINGS_BACKEND",
    completes: ["local", "cloud"],
  },
  replica: {
    kind: "string",
    usage: "the cloud backend's replica file (overrides THINGS_REPLICA)",
    completes: "path",
  },
  page: { kind: "integer", usage: "page number, 1-based (list commands)", fallback: 1 },
  all: { kind: "boolean", usage: "show all items without pagination (list commands)" },
  sort: {
    kind: "string",
    usage: "sort by: date, created, modified, title (list commands)",
    completes: sortKeys,
  },
  desc: { kind: "boolean", usage: "reverse the --sort order (list commands)" },
  tag: {
    kind: "string",
    usage: "keep only items carrying this tag, case-insensitive (list commands)",
  },
  help: { short: "h", kind: "boolean", usage: "show help" },
} satisfies Flags;

/** One run of a command, as the command line assembles it. */
export interface Call {
  readonly args: readonly string[];
  readonly flags: FlagValues;
  readonly format: Format;
  readonly env: Environment;
  /** The backend the global flags select, before it is opened. */
  readonly selection: Selection;
  /** Opens the selected backend once and makes it current. */
  backend(): Promise<Backend>;
}

/** A call as a command sees it: it reads its own flags and the global ones by name and kind. */
export interface CallOf<F extends Flags> extends Omit<Call, "flags"> {
  readonly flags: FlagReader<F> & FlagReader<typeof globalFlags>;
}

/** A call of any command, read through the global flags only. */
export interface AnyCall extends Omit<Call, "flags"> {
  readonly flags: FlagReader<typeof globalFlags>;
}

/** A command as written: its own flags type its run and the flags it names. */
export interface CommandSpec<F extends Flags> extends Omit<
  Command<Call>,
  "flags" | "exclusive" | "required" | "run"
> {
  readonly flags?: F;
  /** Sets of flags of which at most one may be given. */
  readonly exclusive?: readonly (readonly (keyof F & string)[])[];
  readonly required?: readonly (keyof F & string)[];
  readonly run: (call: CallOf<F>) => Promise<void>;
}

/** Declares a command whose run reads only the flags it and the global ones declare. */
export function command<F extends Flags>(spec: CommandSpec<F>): Command<Call> {
  return spec;
}

const formats: readonly Format[] = ["text", "json", "yaml"];

/** Rejects global flag values that no command can use. */
export function checkGlobals(flags: FlagReader<typeof globalFlags>): void {
  const given = formats.filter((format) => flags.boolean(format));
  if (given.length > 1) throw conflictError(given);
  const page = flags.integer("page");
  if (page !== undefined && page < 1) throw new UsageError(`--page must be 1 or more, not ${page}`);
  const sort = flags.string("sort");
  if (sort !== undefined && !sortKeys.some((key) => key === sort)) {
    throw new UsageError(
      `--sort must be ${new Intl.ListFormat("en", { type: "disjunction" }).format(sortKeys)}, not "${sort}"`,
    );
  }
}
