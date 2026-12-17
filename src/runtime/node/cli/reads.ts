import type { CalendarDay } from "../../../core/readmodel/calendar.ts";
import { splitDay } from "../../../core/readmodel/calendar.ts";
import { isStatus } from "../../../core/readmodel/model.ts";
import type { Item, Status } from "../../../core/readmodel/model.ts";
import type { ReadModel } from "../../../core/readmodel/store.ts";
import { view } from "../../../core/readmodel/views.ts";
import type { ViewName } from "../../../core/readmodel/views.ts";
import { NotFoundError, resolve, resolveArea } from "../../../core/resolve/resolve.ts";
import { emptyToUndefined, nonEmpty } from "../../../core/text.ts";
import { areaOutput, itemOutput, tagOutput } from "../../../core/tools/convert.ts";
import { command } from "./context.ts";
import type { AnyCall, Call } from "./context.ts";
import {
  areaAccessors,
  footer,
  groupBy,
  itemAccessors,
  pipeline,
  sortKeys,
  tagAccessors,
} from "./list.ts";
import type { Accessors, ItemGroup, ListOptions } from "./list.ts";
import type { Command } from "./parse.ts";
import { UsageError } from "./parse.ts";
import { encode, itemLine, listHeader, projectDetail, todoDetail } from "./render.ts";

function listOptions(call: AnyCall): ListOptions {
  const { flags } = call;
  return {
    page: flags.integer("page") ?? 1,
    all: flags.boolean("all"),
    sort: sortKeys.find((key) => key === flags.string("sort")),
    desc: flags.boolean("desc"),
    tag: emptyToUndefined(flags.string("tag")),
    limit: flags.integer("limit"),
    format: call.format,
  };
}

function outputItems(
  call: AnyCall,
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
    for (const [index, entry] of groups.entries()) {
      if (index > 0) lines.push("");
      lines.push(entry.header, ...entry.items.map((item) => itemLine(item, calendar, container)));
    }
  } else if (page.length > 0) {
    lines.push(listHeader, ...page.map((item) => itemLine(item, calendar, container)));
  }
  const last = footer(meta);
  if (last !== undefined) lines.push(last);
  if (lines.length > 0) call.env.stdout(`${lines.join("\n")}\n`);
}

function outputList<T>(
  call: AnyCall,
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

const weekdayFormat = new Intl.DateTimeFormat("en-US", { weekday: "long", timeZone: "UTC" });

function weekdayOf(day: CalendarDay): string {
  const [year, month, date] = splitDay(day);
  return weekdayFormat.format(Date.UTC(year, month - 1, date));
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
    if (item.type !== "todo") return "No Project";
    const project = item.project?.title ?? "";
    const area = item.area?.title ?? "";
    if (project !== "") return project;
    return area === "" ? "No Project" : area;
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
  const { name, summary, examples, days } = spec;
  const list = async (call: AnyCall, window?: number): Promise<void> => {
    const { model } = await call.backend();
    outputItems(call, model, view(model, name, window), spec.group, spec.container ?? true);
  };
  if (days === undefined) {
    return command({ name, use: name, summary, group: "Views", examples, args: [0, 0], run: list });
  }
  return command({
    name,
    use: name,
    summary,
    group: "Views",
    examples,
    args: [0, 0],
    flags: {
      days: {
        kind: "integer",
        usage: days.usage,
        ...(days.fallback === 0 ? {} : { fallback: days.fallback }),
      },
    },
    run: (call) => {
      const window = call.flags.integer("days") ?? days.fallback;
      if (window < 0) {
        throw new UsageError(`invalid --days ${window}: the window must be zero or positive`);
      }
      return list(call, window);
    },
  });
}

function projectStatus(name: string): Status | undefined {
  if (name === "any") return undefined;
  if (isStatus(name)) return name;
  throw new UsageError(
    `invalid --status ${JSON.stringify(name)}: use incomplete, completed, canceled, or any`,
  );
}

async function show(call: AnyCall): Promise<void> {
  const [query = ""] = call.args;
  const { model } = await call.backend();
  const items = resolve(model, query);
  const [only] = items;
  if (only === undefined) throw new NotFoundError(query);
  if (items.length > 1) {
    outputItems(call, model, items);
    return;
  }
  const calendar = model.calendar;
  if (only.type === "project") {
    // The to-dos of a trashed project are hidden from every live query.
    const todos = model.todos({
      project: only.uuid,
      status: "incomplete",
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
    const listing =
      todos.length === 0
        ? ""
        : `\n${[listHeader, ...todos.map((todo) => itemLine(todo, calendar))].join("\n")}\n`;
    call.env.stdout(`${projectDetail(only, calendar)}${listing}`);
    return;
  }
  const [todo] = model.todos(
    { uuid: only.uuid, trash: "any", templates: "any", limit: 1 },
    { checklist: true },
  );
  if (todo === undefined) throw new NotFoundError(query);
  call.env.stdout(
    call.format === "text"
      ? todoDetail(todo, calendar)
      : encode(itemOutput(todo, calendar), call.format),
  );
}

/** The commands that read: the views, the collections, and lookup. */
export const readCommands: readonly Command<Call>[] = [
  ...viewSpecs.map(viewCommand),
  command({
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
    flags: {
      area: { kind: "string", usage: "filter by area (name, prefix, or UUID)" },
      status: {
        kind: "string",
        usage: "which projects: incomplete, completed, canceled, or any",
        fallback: "incomplete",
        completes: ["incomplete", "completed", "canceled", "any"],
      },
    },
    run: async (call) => {
      const status = projectStatus(call.flags.string("status") ?? "incomplete");
      const { model } = await call.backend();
      const areaQuery = call.flags.string("area");
      const area = nonEmpty(areaQuery) ? resolveArea(model, areaQuery).uuid : undefined;
      outputItems(call, model, model.projects({ status, area }));
    },
  }),
  command({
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
  }),
  command({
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
  }),
  command({
    name: "show",
    use: "show <query>",
    summary: "Show an item by UUID, prefix, or title (Quick Find)",
    group: "Lookup",
    examples: ["things3 show 3x1QqJqf", 'things3 show "Write report"', "things3 show meeting"],
    args: [1, 1],
    run: show,
  }),
  command({
    name: "search",
    use: "search <query>",
    summary: "Full-text search across todos and projects",
    group: "Lookup",
    examples: ["things3 search meeting", "things3 search report --json"],
    args: [1, 1],
    run: async (call) => {
      const [query = ""] = call.args;
      const { model } = await call.backend();
      const filter = { search: query };
      outputItems(call, model, [...model.todos(filter), ...model.projects(filter)]);
    },
  }),
];
