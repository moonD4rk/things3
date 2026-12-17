import type { Backend, BackendKind, WriteMode, WriteOutcome } from "../../../core/backend.ts";
import { WriteRefusedError } from "../../../core/backend.ts";
import {
  firstWritableDay,
  InputError,
  parseDate,
  parseTimeOfDay,
  parseWhen,
} from "../../../core/change/change.ts";
import type { CalendarDay } from "../../../core/readmodel/calendar.ts";
import { splitDay } from "../../../core/readmodel/calendar.ts";
import { statusCanceled, statusCompleted, statusOpen } from "../../../core/readmodel/model.ts";
import type { Item } from "../../../core/readmodel/model.ts";
import type { ReadModel } from "../../../core/readmodel/store.ts";
import { view } from "../../../core/readmodel/views.ts";
import type { ViewName } from "../../../core/readmodel/views.ts";
import {
  AmbiguousError,
  equalFold,
  matchTitle,
  matchUuid,
  NotFoundError,
  ReadOnlyError,
  resolve,
  resolveArea,
  resolveOne,
} from "../../../core/resolve/resolve.ts";
import type { Match } from "../../../core/resolve/resolve.ts";
import { listIds, searchUrl, showUrl } from "../../../core/scheme/url.ts";
import { unconfirmedMessage } from "../../../core/scheme/writer.ts";
import { areaOutput, itemOutput, tagOutput } from "../../../core/tools/convert.ts";
import {
  addProjectAction,
  addTodoAction,
  completeAction,
  editAction,
  moveAction,
  scheduleAction,
} from "../../../core/tools/writes.ts";
import type { WriteAction } from "../../../core/tools/writes.ts";
import { version } from "../../../core/version.ts";
import type { LogLevel } from "../logger.ts";
import { logLevels } from "../logger.ts";
import {
  areaAccessors,
  footer,
  groupBy,
  itemAccessors,
  pipeline,
  sortKeys,
  tagAccessors,
} from "./list.ts";
import type { Accessors, ItemGroup, ListOptions, SortKey } from "./list.ts";
import type { Command, Flag, FlagValues } from "./parse.ts";
import { UsageError } from "./parse.ts";
import {
  ambiguousError,
  CliError,
  encode,
  itemLine,
  listHeader,
  notFoundError,
  projectDetail,
  shortUuid,
  todoDetail,
} from "./render.ts";
import type { Format } from "./render.ts";

/** Selection is the backend the global flags select, and how far its writer carries a change. */
export interface Selection {
  readonly backend: string | undefined;
  readonly db: string | undefined;
  readonly replica: string | undefined;
  readonly writeMode: WriteMode;
}

/** Opened is a backend with what must be closed when the command ends. */
export interface Opened {
  readonly backend: Backend;
  close(): void;
}

/** ServeOptions are the flags of the mcp command. */
export interface ServeOptions {
  readonly readOnly: boolean;
  readonly maxLimit: number;
  readonly logLevel: LogLevel;
}

/** Environment is what the command line reaches outside the core: its streams and its backends. */
export interface Environment {
  readonly stdout: (text: string) => void;
  readonly stderr: (text: string) => void;
  /** open opens the backend a selection names; it throws UsageError for a selection it cannot serve. */
  readonly open: (selection: Selection) => Opened;
  /** serve runs the MCP server over standard input and output until its client goes away. */
  readonly serve: (selection: Selection, options: ServeOptions) => Promise<void>;
}

/** Call is one run of a command. */
export interface Call {
  readonly args: readonly string[];
  readonly flags: FlagValues;
  readonly format: Format;
  readonly env: Environment;
  /** selection is the backend the global flags select, before it is opened. */
  readonly selection: Selection;
  /** backend opens the selected backend once and makes it current. */
  backend(): Promise<Backend>;
}

/** globalFlags are accepted by every command; the list flags are honored by the list commands only. */
export const globalFlags: readonly Flag[] = [
  { name: "text", kind: "boolean", usage: "output as plain text (default)" },
  { name: "json", short: "j", kind: "boolean", usage: "output as JSON" },
  { name: "yaml", short: "y", kind: "boolean", usage: "output as YAML" },
  { name: "limit", short: "n", kind: "integer", usage: "max items to display (0 = unlimited)" },
  {
    name: "db",
    kind: "string",
    usage: "Things database path (overrides THINGSDB)",
    completes: "path",
  },
  {
    name: "backend",
    kind: "string",
    usage:
      "local (this Mac's Things database) or cloud (a Things Cloud replica); overrides THINGS_BACKEND",
    completes: ["local", "cloud"],
  },
  {
    name: "replica",
    kind: "string",
    usage: "the cloud backend's replica file (overrides THINGS_REPLICA)",
    completes: "path",
  },
  {
    name: "page",
    kind: "integer",
    usage: "page number, 1-based (list commands)",
    fallback: 1,
  },
  { name: "all", kind: "boolean", usage: "show all items without pagination (list commands)" },
  {
    name: "sort",
    kind: "string",
    usage: "sort by: date, created, modified, title (list commands)",
    completes: sortKeys,
  },
  { name: "desc", kind: "boolean", usage: "reverse the --sort order (list commands)" },
  {
    name: "tag",
    kind: "string",
    usage: "keep only items carrying this tag, case-insensitive (list commands)",
  },
  { name: "help", short: "h", kind: "boolean", usage: "help for things3" },
];

/** listOptions reads the list flags of a call. */
export function listOptions(call: Call): ListOptions {
  const sort = sortKeys.find((key) => key === call.flags.string("sort"));
  return {
    page: call.flags.integer("page", 1),
    all: call.flags.boolean("all"),
    sort,
    desc: call.flags.boolean("desc"),
    tag: call.flags.string("tag"),
    limit: call.flags.has("limit") ? call.flags.integer("limit", 0) : undefined,
    format: call.format,
  };
}

/** checkGlobals rejects global flag values that no command can use, as Cobra did at parse time. */
export function checkGlobals(flags: FlagValues): void {
  const formats = ["text", "json", "yaml"].filter((name) => flags.boolean(name));
  if (formats.length > 1) {
    throw new UsageError(
      `if any flags in the group [text json yaml] are set none of the others can be; [${formats.toSorted().join(" ")}] were all set`,
    );
  }
  if (flags.has("page") && flags.integer("page", 1) < 1) {
    throw new UsageError(
      `invalid argument "${flags.string("page")}" for "--page" flag: must be >= 1`,
    );
  }
  const sort = flags.string("sort");
  if (flags.has("sort") && !sortKeys.some((key: SortKey) => key === sort)) {
    throw new UsageError(
      `invalid argument "${sort}" for "--sort" flag: must be one of: date, created, modified, title`,
    );
  }
}

function outputItems(
  call: Call,
  model: ReadModel,
  items: readonly Item[],
  group?: (page: readonly Item[]) => ItemGroup[],
  container = true,
): void {
  const calendar = model.calendar;
  const { page, meta } = pipeline(items, itemAccessors(calendar), listOptions(call));
  if (call.format !== "text") {
    const envelope = {
      items: page.map((item) => itemOutput(item, calendar)),
      total: meta.total,
      page: meta.page,
      pages: meta.pages,
    };
    call.env.stdout(encode(envelope, call.format));
    return;
  }
  const groups = group?.(page) ?? [];
  const lines: string[] = [];
  if (groups.length > 0) {
    groups.forEach((entry, index) => {
      if (index > 0) lines.push("");
      lines.push(entry.header, ...entry.items.map((item) => itemLine(item, calendar, container)));
    });
  } else if (page.length > 0) {
    lines.push(listHeader, ...page.map((item) => itemLine(item, calendar, container)));
  }
  const last = footer(meta);
  if (last !== undefined) lines.push(last);
  if (lines.length > 0) call.env.stdout(`${lines.join("\n")}\n`);
}

function outputList<T>(
  call: Call,
  rows: readonly T[],
  accessors: Accessors<T>,
  output: (row: T) => unknown,
  title: (row: T) => string,
): void {
  const { page, meta } = pipeline(rows, accessors, listOptions(call));
  if (call.format !== "text") {
    const envelope = {
      items: page.map(output),
      total: meta.total,
      page: meta.page,
      pages: meta.pages,
    };
    call.env.stdout(encode(envelope, call.format));
    return;
  }
  const lines = page.map((row) => `- ${title(row)}`);
  const last = footer(meta);
  if (last !== undefined) lines.push(last);
  if (lines.length > 0) call.env.stdout(`${lines.join("\n")}\n`);
}

interface ViewSpec {
  readonly name: ViewName;
  readonly summary: string;
  readonly examples: readonly string[];
  readonly days?: { readonly fallback: number; readonly usage: string };
  readonly group?: (page: readonly Item[]) => ItemGroup[];
  readonly container?: boolean;
}

const weekdays = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

function weekdayOf(day: CalendarDay): string {
  const [year, month, date] = splitDay(day);
  return weekdays[new Date(Date.UTC(year, month - 1, date)).getUTCDay()] ?? "";
}

// Today is sectioned only when This Evening has rows; a plain list reads cleaner otherwise.
function groupToday(page: readonly Item[]): ItemGroup[] {
  const evening = page.filter((item) => item.type === "todo" && item.evening);
  if (evening.length === 0) return [];
  const rest = page.filter((item) => !(item.type === "todo" && item.evening));
  return [
    ...(rest.length > 0 ? [{ header: "Today", items: rest }] : []),
    { header: "This Evening", items: evening },
  ];
}

function groupByUpcomingDay(page: readonly Item[]): ItemGroup[] {
  return groupBy(page, (item) => {
    const day = item.startDate ?? item.deadline;
    return day === undefined ? "No date" : `${day} ${weekdayOf(day)}`;
  });
}

function groupByContainer(page: readonly Item[]): ItemGroup[] {
  return groupBy(page, (item) => {
    if (item.type === "todo" && item.projectTitle !== "") return item.projectTitle;
    if (item.type === "todo" && item.areaTitle !== "") return item.areaTitle;
    return "No Project";
  });
}

const viewSpecs: readonly ViewSpec[] = [
  {
    name: "today",
    summary: "List the Today list, This Evening last",
    examples: ["things3 today", "things3 today --sort title", "things3 today --json"],
    group: groupToday,
  },
  {
    name: "inbox",
    summary: "List todos in the Inbox",
    examples: ["things3 inbox", "things3 inbox --json"],
  },
  {
    name: "upcoming",
    summary: "List scheduled items, repeating series, and deadlines by date",
    examples: ["things3 upcoming", "things3 upcoming --days 7", "things3 upcoming --tag work"],
    days: { fallback: 0, usage: "limit to the next N days (0 = all)" },
    group: groupByUpcomingDay,
  },
  {
    name: "anytime",
    summary: "List available todos grouped by project or area",
    examples: ["things3 anytime", "things3 anytime --json"],
    group: groupByContainer,
    container: false,
  },
  { name: "someday", summary: "List Someday todos and projects", examples: ["things3 someday"] },
  {
    name: "logbook",
    summary: "List completed and canceled items, most recent first",
    examples: ["things3 logbook", "things3 logbook --days 7", "things3 logbook -n 5 --page 2"],
    days: { fallback: 30, usage: "limit to the last N days (0 = all)" },
  },
  {
    name: "deadlines",
    summary: "List open items with deadlines, soonest first",
    examples: ["things3 deadlines", "things3 deadlines --days 7", "things3 deadlines --json"],
    days: {
      fallback: 0,
      usage: "limit to deadlines within the next N days, including overdue (0 = all)",
    },
  },
  {
    name: "trash",
    summary: "List trashed todos and projects",
    examples: ["things3 trash", "things3 trash --json"],
  },
];

function viewCommand(spec: ViewSpec): Command<Call> {
  const days = spec.days;
  return {
    name: spec.name,
    use: spec.name,
    summary: spec.summary,
    group: "Views",
    examples: spec.examples,
    args: [0, 0],
    flags:
      days === undefined
        ? []
        : [
            {
              name: "days",
              kind: "integer",
              usage: days.usage,
              ...(days.fallback === 0 ? {} : { fallback: days.fallback }),
            },
          ],
    run: async (call) => {
      let window: number | undefined;
      if (days !== undefined) {
        window = call.flags.integer("days", days.fallback);
        if (window < 0) {
          throw new UsageError(`invalid --days ${window}: the window must be zero or positive`);
        }
      }
      const { model } = await call.backend();
      outputItems(call, model, view(model, spec.name, window), spec.group, spec.container ?? true);
    },
  };
}

const projectStatuses = new Map<string, number | undefined>([
  ["incomplete", statusOpen],
  ["completed", statusCompleted],
  ["canceled", statusCanceled],
  ["any", undefined],
]);

const collectionCommands: readonly Command<Call>[] = [
  {
    name: "projects",
    use: "projects",
    summary: "List projects",
    group: "Collections",
    examples: [
      "things3 projects",
      "things3 projects --area Work",
      "things3 projects --status completed --sort date --desc",
    ],
    args: [0, 0],
    flags: [
      { name: "area", kind: "string", usage: "filter by area (name, prefix, or UUID)" },
      {
        name: "status",
        kind: "string",
        usage: "which projects: incomplete, completed, canceled, or any",
        fallback: "incomplete",
        completes: ["incomplete", "completed", "canceled", "any"],
      },
    ],
    run: async (call) => {
      const name = call.flags.string("status", "incomplete");
      if (!projectStatuses.has(name)) {
        throw new UsageError(
          `invalid --status ${JSON.stringify(name)}: use incomplete, completed, canceled, or any`,
        );
      }
      const status = projectStatuses.get(name);
      const { model } = await call.backend();
      const areaQuery = call.flags.string("area");
      const area = areaQuery === "" ? undefined : resolveArea(model, areaQuery).uuid;
      const projects = model.projects({
        ...(status === undefined ? {} : { status }),
        ...(area === undefined ? {} : { area }),
      });
      outputItems(call, model, projects);
    },
  },
  {
    name: "areas",
    use: "areas",
    summary: "List all areas",
    group: "Collections",
    examples: ["things3 areas", "things3 areas --json"],
    args: [0, 0],
    run: async (call) => {
      const { model } = await call.backend();
      outputList(call, model.areas(), areaAccessors, areaOutput, (area) => area.title);
    },
  },
  {
    name: "tags",
    use: "tags",
    summary: "List all tags",
    group: "Collections",
    examples: ["things3 tags", "things3 tags --json"],
    args: [0, 0],
    run: async (call) => {
      const { model } = await call.backend();
      outputList(call, model.tags(), tagAccessors, tagOutput, (tag) => tag.title);
    },
  },
];

function itemOf(match: Match): Item | undefined {
  if (match.kind === "todo") return match.todo;
  if (match.kind === "project") return match.project;
  return undefined;
}

async function show(call: Call): Promise<void> {
  const query = call.args[0] ?? "";
  const { model } = await call.backend();
  const items = resolve(model, query).flatMap((match) => itemOf(match) ?? []);
  const [only] = items;
  if (only === undefined) throw notFoundError(query);
  if (items.length > 1) {
    outputItems(call, model, items);
    return;
  }
  const calendar = model.calendar;
  if (only.type === "project") {
    // The to-dos of a trashed project are hidden from every live query.
    const todos = model.todos({
      project: only.uuid,
      status: statusOpen,
      ...(only.trashed ? { trash: "any" } : {}),
    });
    if (call.format !== "text") {
      const detail = {
        project: itemOutput(only, calendar),
        todos: todos.map((todo) => itemOutput(todo, calendar)),
      };
      call.env.stdout(encode(detail, call.format));
      return;
    }
    let text = projectDetail(only, calendar);
    if (todos.length > 0) {
      text += `\n${[listHeader, ...todos.map((todo) => itemLine(todo, calendar))].join("\n")}\n`;
    }
    call.env.stdout(text);
    return;
  }
  const [todo] = model.todos(
    { uuid: only.uuid, trash: "any", templates: "any", limit: 1 },
    { checklist: true },
  );
  if (todo === undefined) throw notFoundError(query);
  call.env.stdout(
    call.format === "text"
      ? todoDetail(todo, calendar)
      : encode(itemOutput(todo, calendar), call.format),
  );
}

const lookupCommands: readonly Command<Call>[] = [
  {
    name: "show",
    use: "show <query>",
    summary: "Show an item by UUID, prefix, or title (Quick Find)",
    group: "Lookup",
    examples: ["things3 show 3x1QqJqf", 'things3 show "Write report"', "things3 show meeting"],
    args: [1, 1],
    run: show,
  },
  {
    name: "search",
    use: "search <query>",
    summary: "Full-text search across todos and projects",
    group: "Lookup",
    examples: ["things3 search meeting", "things3 search report --json"],
    args: [1, 1],
    run: async (call) => {
      const { model } = await call.backend();
      const filter = { search: call.args[0] ?? "" };
      outputItems(call, model, [...model.todos(filter), ...model.projects(filter)]);
    },
  },
];

const writeFlags: readonly Flag[] = [
  {
    name: "dry-run",
    kind: "boolean",
    usage:
      "print what would be sent (a things:/// URL, or a Things Cloud commit) without sending it",
  },
  { name: "no-verify", kind: "boolean", usage: "skip reading the change back after sending it" },
];

const notesFlag: Flag = { name: "notes", kind: "string", usage: "notes" };
const whenFlag: Flag = {
  name: "when",
  kind: "string",
  usage: "when: today|tomorrow|evening|anytime|someday|YYYY-MM-DD",
  completes: ["today", "tomorrow", "evening", "anytime", "someday"],
};
const deadlineFlag: Flag = { name: "deadline", kind: "string", usage: "deadline (YYYY-MM-DD)" };
const reminderFlag: Flag = { name: "reminder", kind: "string", usage: "reminder time (HH:MM)" };
const tagsFlag: Flag = { name: "tags", kind: "string", usage: "tags (comma-separated)" };
const areaPlacement: Flag = {
  name: "area",
  kind: "string",
  usage: "place in an area (name, prefix, or UUID)",
};

/** splitTags splits a comma-separated tag list, trimming each tag and dropping empty ones. */
export function splitTags(text: string): string[] {
  return text
    .split(",")
    .map((tag) => tag.trim())
    .filter((tag) => tag !== "");
}

const localHint = "write commands require macOS with Things installed";

function writeFailure(error: unknown, kind: BackendKind): unknown {
  if (
    error instanceof InputError ||
    error instanceof ReadOnlyError ||
    error instanceof NotFoundError ||
    error instanceof AmbiguousError ||
    error instanceof UsageError
  ) {
    return error;
  }
  if (error instanceof WriteRefusedError) return new CliError(`${error.message}; ${error.hint}`);
  if (kind === "local" && error instanceof Error) {
    return new CliError(`${error.message} (${localHint})`);
  }
  return error;
}

async function write(call: Call, action: string, run: WriteAction): Promise<void> {
  const backend = await call.backend();
  const writer = backend.writer;
  if (writer === undefined) {
    throw new CliError("writes through Things Cloud are off; set THINGS_WRITES=1 to turn them on");
  }
  let outcome: WriteOutcome;
  try {
    outcome = await run(writer, backend);
  } catch (error) {
    throw writeFailure(error, backend.kind);
  }
  report(call, action, outcome, backend);
}

function report(call: Call, action: string, outcome: WriteOutcome, backend: Backend): void {
  const dryRun = call.selection.writeMode === "preview";
  const { item } = outcome;
  const calendar = backend.model.calendar;
  if (call.format !== "text") {
    const result = {
      action,
      ...(dryRun ? { dry_run: true } : {}),
      verified: outcome.verified,
      ...(outcome.url === undefined ? {} : { url: outcome.url }),
      ...(outcome.commit === undefined ? {} : { commit: outcome.commit }),
      ...(item === undefined
        ? {}
        : { type: item.type, item: itemOutput(item, calendar), uuid: item.uuid }),
      ...(outcome.message === undefined ? {} : { message: outcome.message }),
    };
    call.env.stdout(encode(result, call.format));
    return;
  }
  if (dryRun && outcome.url !== undefined) {
    call.env.stdout(`${outcome.url}\n`);
    return;
  }
  if (dryRun && outcome.commit !== undefined) {
    call.env.stdout(`${JSON.stringify(outcome.commit, null, 2)}\n`);
    return;
  }
  // As in Go, the plain caveat adds nothing to the line on stdout, so only a detailed one is shown.
  if (outcome.message !== undefined && !outcome.verified && outcome.message !== unconfirmedMessage)
    call.env.stderr(`${outcome.message}\n`);
  if (!outcome.verified) {
    const sent = backend.kind === "local" ? "sent to Things" : "committed to Things Cloud";
    call.env.stdout(`${action}: ${sent} (not yet confirmed)\n`);
    return;
  }
  if (outcome.message !== undefined) call.env.stderr(`${outcome.message}\n`);
  call.env.stdout(
    `${action}: ${item === undefined ? (outcome.message ?? "") : itemLine(item, calendar)}\n`,
  );
}

const addProjectCommand: Command<Call> = {
  name: "project",
  use: "project <title>",
  summary: "Add a project",
  examples: [
    'things3 add project "Website" --area Work --tags q3',
    'things3 add project "Trip" --todos Flights --todos Hotel',
  ],
  args: [1, 1],
  flags: [
    notesFlag,
    whenFlag,
    deadlineFlag,
    reminderFlag,
    tagsFlag,
    areaPlacement,
    { name: "todos", kind: "strings", usage: "initial todo (repeatable)" },
    ...writeFlags,
  ],
  run: (call) => {
    refuseEmpty(call.flags);
    return write(
      call,
      "add",
      addProjectAction({
        title: call.args[0] ?? "",
        notes: call.flags.string("notes"),
        when: call.flags.string("when"),
        deadline: call.flags.string("deadline"),
        reminder: call.flags.string("reminder"),
        tags: splitTags(call.flags.string("tags")),
        area: call.flags.string("area"),
        todos: call.flags.strings("todos"),
      }),
    );
  },
};

function completeCommand(name: "done" | "cancel"): Command<Call> {
  const verb = name === "done" ? "Complete" : "Cancel";
  const sample = name === "done" ? '"Buy milk"' : '"Old task"';
  return {
    name,
    use: `${name} <query>`,
    summary: `${verb} a todo or project`,
    group: "Actions",
    examples: [`things3 ${name} ${sample}`, `things3 ${name} a1b2c3d4 --dry-run`],
    args: [1, 1],
    flags: writeFlags,
    run: (call) =>
      write(
        call,
        name,
        completeAction({
          target: call.args[0] ?? "",
          status: name === "done" ? "completed" : "canceled",
        }),
      ),
  };
}

const whenKeywords = new Set(["today", "tomorrow", "evening", "anytime", "someday"]);

const editFlags: readonly Flag[] = [
  { name: "title", kind: "string", usage: "set the title" },
  { name: "notes", kind: "string", usage: "replace the notes" },
  { name: "clear-notes", kind: "boolean", usage: "clear the notes" },
  { name: "prepend-notes", kind: "string", usage: "prepend to the notes" },
  { name: "append-notes", kind: "string", usage: "append to the notes" },
  { name: "deadline", kind: "string", usage: "set the deadline (YYYY-MM-DD)" },
  { name: "clear-deadline", kind: "boolean", usage: "clear the deadline" },
  {
    name: "reminder",
    kind: "string",
    usage: "set the reminder time (HH:MM), keeping the scheduled day",
  },
  { name: "tags", kind: "string", usage: "replace tags (comma-separated)" },
  { name: "clear-tags", kind: "boolean", usage: "remove every tag" },
  { name: "add-tags", kind: "string", usage: "add tags (comma-separated)" },
  {
    name: "checklist",
    kind: "strings",
    usage: "replace the checklist with this item (repeatable; todos only)",
  },
  { name: "clear-checklist", kind: "boolean", usage: "remove the checklist" },
  {
    name: "prepend-checklist",
    kind: "strings",
    usage: "add a checklist item at the top (repeatable)",
  },
  {
    name: "append-checklist",
    kind: "strings",
    usage: "add a checklist item at the bottom (repeatable)",
  },
];

// The tools read an empty value as unset; Go refused a flag given empty, with the parser's own message.
function refuseEmpty(flags: FlagValues): void {
  if (flags.has("when") && flags.string("when") === "") parseWhen("", firstWritableDay);
  if (flags.has("deadline") && flags.string("deadline") === "") parseDate("deadline", "");
  if (flags.has("reminder") && flags.string("reminder") === "") parseTimeOfDay("");
}

// editIsBlank is Go's Edit.Empty over the flags: empty text to add and empty lists change nothing.
function editIsBlank(flags: FlagValues): boolean {
  const given = ["title", "notes", "deadline", "reminder"].some((name) => flags.has(name));
  const switched = ["clear-notes", "clear-deadline", "clear-tags", "clear-checklist"].some((name) =>
    flags.boolean(name),
  );
  const texts = ["prepend-notes", "append-notes"].some((name) => flags.string(name) !== "");
  const tags = ["tags", "add-tags"].some((name) => splitTags(flags.string(name)).length > 0);
  const lines = ["checklist", "prepend-checklist", "append-checklist"].some(
    (name) => flags.strings(name).length > 0,
  );
  return !given && !switched && !texts && !tags && !lines;
}

function listed(values: readonly string[]): readonly string[] | undefined {
  return values.length === 0 ? undefined : values;
}

const actionCommands: readonly Command<Call>[] = [
  {
    name: "add",
    use: "add <title>",
    summary: "Add a todo",
    group: "Actions",
    examples: [
      'things3 add "Buy milk" --when today',
      'things3 add "Email Bob" --project Work --tags urgent',
      'things3 add "Plan trip" --checklist Flights --checklist Hotel',
    ],
    args: [1, 1],
    flags: [
      notesFlag,
      whenFlag,
      deadlineFlag,
      reminderFlag,
      { name: "project", kind: "string", usage: "place in a project (name, prefix, or UUID)" },
      areaPlacement,
      { name: "heading", kind: "string", usage: "place under a heading (requires --project)" },
      tagsFlag,
      { name: "checklist", kind: "strings", usage: "checklist item (repeatable)" },
      ...writeFlags,
    ],
    exclusive: [
      ["project", "area"],
      ["area", "heading"],
    ],
    subcommands: [addProjectCommand],
    run: (call) => {
      const { flags } = call;
      refuseEmpty(flags);
      if (flags.string("heading") !== "" && flags.string("project") === "") {
        throw new UsageError("--heading requires --project");
      }
      return write(
        call,
        "add",
        addTodoAction({
          title: call.args[0] ?? "",
          notes: flags.string("notes"),
          when: flags.string("when"),
          deadline: flags.string("deadline"),
          reminder: flags.string("reminder"),
          tags: splitTags(flags.string("tags")),
          checklist: flags.strings("checklist"),
          project: flags.string("project"),
          area: flags.string("area"),
          heading: flags.string("heading"),
        }),
      );
    },
  },
  completeCommand("done"),
  completeCommand("cancel"),
  {
    name: "schedule",
    use: "schedule <query> <when>",
    summary: "Schedule a todo or project (the app's When)",
    group: "Actions",
    examples: [
      'things3 schedule "Buy milk" today',
      "things3 schedule a1b2c3d4 evening",
      'things3 schedule "Report" 2026-08-01 --reminder 09:00',
    ],
    args: [2, 2],
    flags: [
      {
        name: "reminder",
        kind: "string",
        usage: "also set a reminder time (HH:MM); needs a day, not anytime or someday",
      },
      ...writeFlags,
    ],
    run: (call) => {
      if (call.args[1] === "") parseWhen("", firstWritableDay);
      refuseEmpty(call.flags);
      return write(
        call,
        "schedule",
        scheduleAction({
          target: call.args[0] ?? "",
          when: call.args[1] ?? "",
          reminder: call.flags.string("reminder"),
        }),
      );
    },
  },
  {
    name: "move",
    use: "move <query>",
    summary: "Move a todo or project to a project or area (the app's Move)",
    group: "Actions",
    examples: ['things3 move "Buy milk" --to Groceries', "things3 move a1b2c3d4 --to Work"],
    args: [1, 1],
    flags: [
      { name: "to", kind: "string", usage: "destination project or area (required)" },
      ...writeFlags,
    ],
    required: ["to"],
    run: async (call) => {
      const to = call.flags.string("to");
      if (equalFold(to, "inbox")) {
        const { kind } = await call.backend();
        throw new InputError(
          kind === "cloud"
            ? "moving items to the Inbox is not supported; use the Things app"
            : "the Things URL scheme cannot move items to Inbox; use the Things app",
        );
      }
      if (whenKeywords.has(to.toLowerCase())) {
        throw new InputError('"--to" takes a project or area; use "things3 schedule" for dates');
      }
      await write(call, "move", moveAction({ target: call.args[0] ?? "", to }));
    },
  },
  {
    name: "edit",
    use: "edit <query>",
    summary: "Edit a todo or project's attributes",
    group: "Actions",
    examples: [
      'things3 edit "Buy milk" --title "Buy oat milk"',
      "things3 edit a1b2c3d4 --add-tags urgent --reminder 09:00",
      'things3 edit "Report" --deadline 2026-08-01',
      'things3 edit "Pack" --append-checklist Passport --append-checklist Charger',
    ],
    args: [1, 1],
    flags: [...editFlags, ...writeFlags],
    run: (call) => {
      const { flags } = call;
      refuseEmpty(flags);
      if (editIsBlank(flags)) throw new InputError("nothing to edit; pass at least one flag");
      if (flags.has("notes") && flags.boolean("clear-notes")) {
        throw new InputError("notes and clear notes are mutually exclusive");
      }
      return write(
        call,
        "edit",
        editAction({
          target: call.args[0] ?? "",
          ...(flags.has("title") ? { title: flags.string("title") } : {}),
          ...(flags.has("notes") ? { notes: flags.string("notes") } : {}),
          prepend_notes: flags.string("prepend-notes"),
          append_notes: flags.string("append-notes"),
          // The tools read empty notes as unset; on the command line --notes "" clears them, as in Go.
          clear_notes:
            flags.boolean("clear-notes") || (flags.has("notes") && flags.string("notes") === ""),
          deadline: flags.string("deadline"),
          clear_deadline: flags.boolean("clear-deadline"),
          reminder: flags.string("reminder"),
          tags: listed(splitTags(flags.string("tags"))) ?? null,
          add_tags: listed(splitTags(flags.string("add-tags"))) ?? null,
          clear_tags: flags.boolean("clear-tags"),
          checklist: listed(flags.strings("checklist")) ?? null,
          prepend_checklist: listed(flags.strings("prepend-checklist")) ?? null,
          append_checklist: listed(flags.strings("append-checklist")) ?? null,
          clear_checklist: flags.boolean("clear-checklist"),
        }),
      );
    },
  },
  {
    name: "open",
    use: "open [query|view]",
    summary: "Reveal an item, built-in list, or search in Things.app",
    group: "Actions",
    examples: [
      "things3 open",
      "things3 open today",
      'things3 open "Buy milk"',
      "things3 open --search invoice",
    ],
    args: [0, 1],
    flags: [
      {
        name: "search",
        kind: "string",
        usage: "open the app's search for this text instead of an item or list",
      },
      { name: "dry-run", kind: "boolean", usage: "print the things:/// URL without opening it" },
    ],
    run: openCommand,
  },
];

const openViews = new Set([
  "inbox",
  "today",
  "upcoming",
  "anytime",
  "someday",
  "logbook",
  "deadlines",
]);

async function openCommand(call: Call): Promise<void> {
  const search = call.flags.string("search");
  const [query] = call.args;
  if (search !== "" && query !== undefined) {
    throw new UsageError(
      "--search opens the app's search; it cannot be combined with an item or view",
    );
  }
  let url: string;
  let message: string;
  let item: Item | undefined;
  const name = query?.toLowerCase() ?? "today";
  if (search !== "") {
    url = searchUrl(search);
    message = `search: ${search}`;
  } else if (openViews.has(name)) {
    url = showUrl(listIds[viewList(name)]);
    message = name;
  } else {
    const { model } = await call.backend();
    const match = resolveOne(model, query ?? "", "open");
    url = showUrl(matchUuid(match));
    message = matchTitle(match);
    item = itemOf(match);
  }
  const dryRun = call.flags.boolean("dry-run");
  const opened = dryRun ? false : await (await call.backend()).open(url);
  if (call.format !== "text") {
    const result = {
      action: "open",
      ...(dryRun ? { dry_run: true } : {}),
      verified: opened,
      url,
      ...(item === undefined ? {} : { type: item.type, uuid: item.uuid }),
      message,
    };
    call.env.stdout(encode(result, call.format));
    return;
  }
  call.env.stdout(opened ? `opened: ${message}\n` : `${url}\n`);
}

function viewList(name: string): keyof typeof listIds {
  const lists: readonly (keyof typeof listIds)[] = [
    "inbox",
    "today",
    "upcoming",
    "anytime",
    "someday",
    "logbook",
    "deadlines",
  ];
  return lists.find((list) => list === name) ?? "today";
}

const mcpCommand: Command<Call> = {
  name: "mcp",
  use: "mcp",
  summary: "Serve the Model Context Protocol over stdio for AI assistants",
  long: `mcp runs a local Model Context Protocol server over stdio, exposing the same
verbs as the CLI as MCP tools. Configure an MCP client to launch it with
{"command": "things3", "args": ["mcp"]}. On the local backend reads query the
database and writes run through the Things URL scheme; on the cloud backend both
go through a replica synced with Things Cloud. Logs go to stderr; stdout carries
the protocol. The server stops at the end of standard input or on SIGINT/SIGTERM.`,
  group: "Actions",
  examples: [
    "things3 mcp",
    "things3 mcp --read-only",
    "things3 mcp --max-limit 20",
    "things3 mcp --backend cloud",
  ],
  args: [0, 0],
  flags: [
    { name: "read-only", kind: "boolean", usage: "register only the read tools" },
    {
      name: "log-level",
      kind: "string",
      usage: "log level: debug, info, warn, or error",
      fallback: "info",
      completes: logLevels,
    },
    {
      name: "max-limit",
      kind: "integer",
      usage: "cap the list page size for the session; 0 uses the built-in maximum",
    },
  ],
  run: async (call) => {
    const maxLimit = call.flags.integer("max-limit", 0);
    if (maxLimit < 0) {
      throw new UsageError(
        `invalid --max-limit ${maxLimit}: use 0 for the built-in maximum, or a positive page size`,
      );
    }
    const name = call.flags.string("log-level", "info");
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
};

const versionCommand: Command<Call> = {
  name: "version",
  use: "version",
  summary: "Print version information",
  args: [0, 0],
  run: (call) => {
    call.env.stdout(`things3 ${version}\n`);
    return Promise.resolve();
  },
};

/** commands are the subcommands of things3, in help order. */
export const commands: readonly Command<Call>[] = [
  ...viewSpecs.map(viewCommand),
  ...collectionCommands,
  ...lookupCommands,
  ...actionCommands,
  mcpCommand,
  versionCommand,
];

/** candidatesOf lists the matches of an ambiguous query as the error report shows them. */
export function candidatesOf(
  error: AmbiguousError,
): { uuid: string; type: string; title: string }[] {
  return error.matches.map((match) => ({
    uuid: shortUuid(matchUuid(match)),
    type: match.kind,
    title: matchTitle(match),
  }));
}

/** toCliError gives any failure its message and exit code. */
export function toCliError(error: unknown): CliError {
  if (error instanceof CliError) return error;
  if (error instanceof NotFoundError) return notFoundError(error.query);
  if (error instanceof AmbiguousError) return ambiguousError(error.query, candidatesOf(error));
  return new CliError(error instanceof Error ? error.message : String(error));
}
