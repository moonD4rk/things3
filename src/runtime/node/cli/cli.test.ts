import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import type { WriteMode } from "../../../core/backend.ts";
import { isRecord } from "../../../core/json.ts";
import { Calendar } from "../../../core/readmodel/calendar.ts";
import { statusOpen } from "../../../core/readmodel/model.ts";
import type { Item, Project, Todo } from "../../../core/readmodel/model.ts";
import { ReadModel } from "../../../core/readmodel/store.ts";
import * as views from "../../../core/readmodel/views.ts";
import { defaultConfirmOptions } from "../../../core/scheme/confirm.ts";
import { readAuthToken, SchemeWriter } from "../../../core/scheme/writer.ts";
import { fixtureCopy } from "../fixture.ts";
import type { FixtureCopy } from "../fixture.ts";
import { runCli } from "./cli.ts";
import { commands, globalFlags } from "./commands.ts";
import type { Call, Environment, Selection, ServeOptions } from "./commands.ts";
import { defaultPageSize } from "./list.ts";
import type { Command } from "./parse.ts";
import { UsageError } from "./parse.ts";
import { ambiguousError, containerOf, errorText } from "./render.ts";

const now = Date.parse("2025-04-01T12:00:00-04:00");
const clock = { now: () => now };
const calendar = new Calendar("America/New_York");
const copies: FixtureCopy[] = [];

// Fixture rows and counts the Go suite names.
const uuid = {
  todoInToday: "5pUx6PESj3ctFYbgth1PXY",
  completedInToday: "56dtXSk3A373M6n4eqGyr3",
  todoInHeading: "HbKGAeZKFDkWH5osSBNHvz",
  trashedTodo: "Tmt3omxtu61wAoTaSLweQy",
  template: "N1PJHsbjct4mb1bhcs7aHa",
  templateInstance: "K9bx7h1xCJdevvyWardZDq",
  projectInArea1: "3x1QqJqfvZyhtw8NSdnZqG",
};
const count = { inbox: 2, deadlines: 4, areas: 3, tags: 5 };
const authToken = "vKkylosuSuGwxrz7qcklOw";
const hint =
  "hint: rerun with a UUID from the list as the query (a prefix of 4 or more characters also works)";

afterAll(() => {
  for (const copy of copies) copy.remove();
});

/** Ran is what one command line printed and how it exited. */
interface Ran {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
  /** sent are the things:/// URLs handed to the app, in order. */
  readonly sent: readonly string[];
  readonly opened: readonly string[];
  /** selections are the backends the command line asked for, in order. */
  readonly selections: readonly Selection[];
  /** served are the options of the MCP servers the command line started. */
  readonly served: readonly ServeOptions[];
}

/** cli runs a command line over a copy of the fixture, with the clock of the golden files. */
async function cli(...args: string[]): Promise<Ran> {
  return cliOn(fixture(), ...args);
}

function fixture(...statements: string[]): FixtureCopy {
  const copy = fixtureCopy(...statements);
  copies.push(copy);
  return copy;
}

async function cliOn(copy: FixtureCopy, ...args: string[]): Promise<Ran> {
  let stdout = "";
  let stderr = "";
  const sent: string[] = [];
  const opened: string[] = [];
  const selections: Selection[] = [];
  const served: ServeOptions[] = [];
  const env: Environment = {
    stdout: (text) => {
      stdout += text;
    },
    stderr: (text) => {
      stderr += text;
    },
    open: (selection: Selection) => {
      selections.push(selection);
      if (selection.backend !== undefined && selection.backend !== "local") {
        throw new UsageError(`invalid backend "${selection.backend}": use local or cloud`);
      }
      const model = new ReadModel(copy.db, clock, calendar);
      const mode: WriteMode = selection.writeMode;
      return {
        backend: {
          kind: "local",
          model,
          prepare: () => Promise.resolve(),
          open: (url) => {
            opened.push(url);
            return Promise.resolve(true);
          },
          writer: new SchemeWriter({
            model,
            token: () => readAuthToken(copy.db),
            run: (url) => {
              sent.push(url);
              return Promise.resolve();
            },
            confirm: { ...defaultConfirmOptions(clock), budget: 0 },
            mode,
          }),
        },
        close: () => undefined,
      };
    },
    serve: (selection, options) => {
      selections.push(selection);
      served.push(options);
      return Promise.resolve();
    },
  };
  const code = await runCli(args, env);
  return { code, stdout, stderr, sent, opened, selections, served };
}

/** fixtureModel reads a fresh copy of the fixture as the commands do, for expectations taken from the core. */
function fixtureModel(): ReadModel {
  return new ReadModel(fixture().db, clock, calendar);
}

/** uuidOf finds the entity of an exact title among those read from the fixture. */
function uuidOf(
  entities: readonly { readonly uuid: string; readonly title: string }[],
  title: string,
): string {
  const entity = entities.find((entry) => entry.title === title);
  if (entity === undefined) throw new Error(`the fixture has no ${title}`);
  return entity.uuid;
}

function lines(text: string): string[] {
  return text.split("\n").filter((line) => line !== "");
}

/** lineContaining is the first line of text that contains needle. */
function lineContaining(text: string, needle: string): string {
  const line = text.split("\n").find((entry) => entry.includes(needle));
  if (line === undefined) throw new Error(`no line contains ${needle} in:\n${text}`);
  return line;
}

/** rows are the item rows of a text list: a square mark for a to-do, a round one for a project. */
function rows(text: string): string[] {
  return lines(text).filter((line) => line.startsWith("[") || line.startsWith("("));
}

/** headers are the lines of a text list that are neither rows, the column header, nor the footer. */
function headers(text: string): string[] {
  return lines(text).filter(
    (line) => !/^[[(]/u.test(line) && !line.startsWith("STATUS") && !line.startsWith("-- "),
  );
}

/** Envelope is the JSON of a list command: one page of items and where it sits in the whole list. */
interface Envelope {
  readonly items: readonly Readonly<Record<string, unknown>>[];
  readonly total: number;
  readonly page: number;
  readonly pages: number;
}

/** envelope parses the JSON a list command prints. */
function envelope(text: string): Envelope {
  const value = record(text);
  const items = value["items"];
  const total = value["total"];
  const page = value["page"];
  const pages = value["pages"];
  if (
    !Array.isArray(items) ||
    typeof total !== "number" ||
    typeof page !== "number" ||
    typeof pages !== "number"
  ) {
    throw new Error(`not a list envelope:\n${text}`);
  }
  const objects = items.filter(isRecord);
  if (objects.length !== items.length) throw new Error(`an item is not an object:\n${text}`);
  return { items: objects, total, page, pages };
}

/** record parses JSON that must be an object. */
function record(text: string): Readonly<Record<string, unknown>> {
  const value: unknown = JSON.parse(text);
  if (!isRecord(value)) throw new Error(`not a JSON object:\n${text}`);
  return value;
}

/** stringField is a string field of a decoded item, or undefined when it is absent. */
function stringField(item: Readonly<Record<string, unknown>>, key: string): string | undefined {
  const value = item[key];
  return typeof value === "string" ? value : undefined;
}

/** yamlNumber reads a top-level whole number from YAML output. */
function yamlNumber(yaml: string, key: string): number | undefined {
  const match = new RegExp(`^${key}: (\\d+)$`, "mu").exec(yaml);
  return match?.[1] === undefined ? undefined : Number(match[1]);
}

/** sortDate is the instant --sort date orders an item by: when it closed, else its deadline, else its day. */
function sortDate(item: Readonly<Record<string, unknown>>): number | undefined {
  const stopped = stringField(item, "completed_at");
  if (stopped !== undefined) return Date.parse(stopped) / 1000;
  const day = stringField(item, "deadline") ?? stringField(item, "when");
  return day === undefined ? undefined : calendar.startOf(day);
}

/** deadlineWindow counts the deadlines listed under the given flags, and those without a deadline. */
async function deadlineWindow(...flags: string[]): Promise<{ total: number; undated: number }> {
  const list = envelope((await cli("deadlines", "--json", "--all", ...flags)).stdout);
  const undated = list.items.filter((item) => item["deadline"] === undefined).length;
  return { total: list.total, undated };
}

/** logbookTitles are the titles of the whole logbook sorted by title, lowercased for comparison. */
async function logbookTitles(...flags: string[]): Promise<string[]> {
  const args = ["logbook", "--days", "0", "--all", "--sort", "title", "--json", ...flags];
  const list = envelope((await cli(...args)).stdout);
  return list.items.map((item) => (stringField(item, "title") ?? "").toLowerCase());
}

/** candidateLines checks an ambiguity report in text: the error, one line per candidate, and the hint. */
function candidateLines(stderr: string, error: string, candidate: RegExp): string[] {
  const [first, ...rest] = lines(stderr);
  expect(first).toBe(`Error: ${error}`);
  expect(rest.at(-1)).toBe(hint);
  const candidates = rest.slice(0, -1);
  expect(candidates.filter((line) => !candidate.test(line))).toEqual([]);
  return candidates;
}

/** dryRunUrl runs a write with --dry-run and parses the things:/// URL it prints instead of sending. */
function dryRunUrl(...args: string[]): Promise<URL> {
  return dryRunUrlOn(fixture(), ...args);
}

async function dryRunUrlOn(copy: FixtureCopy, ...args: string[]): Promise<URL> {
  const ran = await cliOn(copy, ...args, "--dry-run");
  expect(ran.code, ran.stderr).toBe(0);
  expect(ran.sent).toEqual([]);
  const url = new URL(ran.stdout.trim());
  expect(url.protocol).toBe("things:");
  return url;
}

/** params are the decoded parameters of a URL, so their order does not matter. */
function params(url: URL): Record<string, string> {
  return Object.fromEntries(url.searchParams);
}

/** documented lists a command tree, each command with its path as help names it. */
function documented(
  list: readonly Command<Call>[],
  parent = "",
): { path: string; command: Command<Call> }[] {
  return list.flatMap((command) => {
    const path = `${parent}${command.name}`;
    return [{ path, command }, ...documented(command.subcommands ?? [], `${path} `)];
  });
}

const blank = {
  uuid: "ItemUuid",
  title: "Item",
  status: statusOpen,
  notes: "",
  start: 1,
  areaUuid: "",
  areaTitle: "",
  tags: [],
  startDate: undefined,
  deadline: undefined,
  reminder: undefined,
  createdAt: undefined,
  modifiedAt: undefined,
  completedAt: undefined,
  canceledAt: undefined,
  trashed: false,
  repeating: false,
  template: false,
  repeat: undefined,
};

/** todoIn is a to-do placed under the titled project, heading, and area. */
function todoIn(place: {
  readonly projectTitle?: string;
  readonly headingTitle?: string;
  readonly areaTitle?: string;
}): Todo {
  return {
    ...blank,
    type: "todo",
    projectUuid: "",
    projectTitle: "",
    headingUuid: "",
    headingTitle: "",
    evening: false,
    checklist: [],
    ...place,
  };
}

/** projectIn is a project in the titled area, or on its own for "". */
function projectIn(areaTitle: string): Project {
  return { ...blank, type: "project", areaTitle };
}

describe("the command line", () => {
  it("prints the root help with the command groups", async () => {
    const ran = await cli("--help");
    expect(ran.code).toBe(0);
    for (const group of ["Views:", "Collections:", "Lookup:", "Actions:"]) {
      expect(ran.stdout).toContain(group);
    }
  });

  it("lists today as rows under a header", async () => {
    const ran = await cli("today", "--all");
    expect(ran.code).toBe(0);
    expect(lines(ran.stdout)[0]).toBe("STATUS   UUID      TITLE");
  });

  it("wraps json lists in the envelope", async () => {
    const ran = await cli("inbox", "--json");
    const parsed: unknown = JSON.parse(ran.stdout);
    expect(parsed).toMatchObject({ page: 1 });
  });

  it("prints a dry run's URL without sending it", async () => {
    const ran = await cli("add", "Buy milk", "--when", "2025-04-02", "--dry-run");
    expect(ran.code).toBe(0);
    expect(ran.stdout).toMatch(/^things:\/\/\/add\?/u);
    expect(ran.sent).toEqual([]);
  });

  it("exits 1 for a query that names nothing", async () => {
    const ran = await cli("show", "no such item anywhere");
    expect(ran.code).toBe(1);
    expect(ran.stderr).toBe('Error: no item matches "no such item anywhere"\n');
  });
});

describe("views, collections, and lookups", () => {
  it.each([
    ["inbox", count.inbox],
    ["deadlines", count.deadlines],
  ])("counts the rows of %s", async (name, want) => {
    const ran = await cli(name, "--json");
    expect(ran.code).toBe(0);
    expect(envelope(ran.stdout).total).toBe(want);
  });

  it("lists the to-do in Today in today", async () => {
    const ran = await cli("today", "--json");
    expect(envelope(ran.stdout).items.map((item) => item["uuid"])).toContain(uuid.todoInToday);
  });

  it("sections today into Today and This Evening only when the evening has rows", async () => {
    expect((await cli("today")).stdout).not.toContain("This Evening");
    const evening = fixture(`UPDATE TMTask SET startBucket = 1 WHERE uuid = '${uuid.todoInToday}'`);
    const sectioned = (await cliOn(evening, "today")).stdout;
    const short = uuid.todoInToday.slice(0, 8);
    const [today = "", tonight = "", ...rest] = sectioned.split("\n\n");
    expect(lines(today)[0]).toBe("Today");
    expect(today).not.toContain(short);
    expect(lines(tonight)).toEqual(["This Evening", lineContaining(sectioned, short)]);
    expect(rest).toEqual([]);
  });

  it("groups upcoming under its days, and keeps its JSON a list envelope", async () => {
    expect(headers((await cli("upcoming")).stdout)).toEqual([
      "2026-09-17 Thursday",
      "2040-01-01 Sunday",
      "2040-11-04 Sunday",
    ]);
    expect(envelope((await cli("upcoming", "--json")).stdout).total).toBe(3);
  });

  it("groups anytime under its projects and areas, and keeps its JSON a list envelope", async () => {
    expect(headers((await cli("anytime")).stdout)).toEqual([
      "No Project",
      "Project without Area",
      "Area 3",
      "Area 1",
      "Project in Area 1",
    ]);
    expect(envelope((await cli("anytime", "--json")).stdout).total).toBe(10);
  });

  it.each<[string, readonly string[], (read: ReadModel) => Item[]]>([
    ["inbox", ["inbox"], views.inbox],
    ["today", ["today"], views.today],
    ["upcoming", ["upcoming"], views.upcoming],
    ["anytime", ["anytime"], views.anytime],
    ["someday", ["someday"], views.someday],
    ["deadlines", ["deadlines"], views.deadlines],
    ["trash", ["trash"], views.trash],
    ["logbook", ["logbook", "--days", "0"], views.logbook],
  ])("prints exactly the core's %s view, in its order", async (_name, args, view) => {
    const want = view(fixtureModel());
    expect(want.length).toBeGreaterThan(0);
    const ran = await cli(...args, "--all", "--json");
    expect(envelope(ran.stdout).items.map((item) => [item["type"], item["uuid"]])).toEqual(
      want.map((item) => [item.type, item.uuid]),
    );
  });

  it("marks a to-do square and a project round, so a list needs no type column", async () => {
    const today = (await cli("today")).stdout;
    expect(lineContaining(today, "PgsWnDkz")).toBe(
      "( )      PgsWnDkz  Project in Today | 2021-04-17",
    );
    expect(lineContaining(today, uuid.todoInToday.slice(0, 8))).toBe(
      "[ ]      5pUx6PES  To-Do in Today | 2021-03-28 | #Office",
    );
    expect(today).not.toContain("TYPE");
    const logbook = (await cli("logbook", "--days", "0", "--all")).stdout;
    expect(lineContaining(logbook, "CmpltdPr")).toMatch(/^\(x\) /u);
    expect(lineContaining(logbook, "SkLdfSe1")).toMatch(/^\(-\) /u);
    expect(lineContaining((await cli("projects")).stdout, "3x1QqJqf")).toBe(
      "( )      3x1QqJqf  Project in Area 1 | @Area 1",
    );
  });

  it("lists the logbook most recent first, and -n keeps the most recent", async () => {
    const all = envelope((await cli("logbook", "--days", "0", "--json")).stdout).items;
    expect(all.length).toBeGreaterThanOrEqual(2);
    const stopped = all.map((item) => Date.parse(stringField(item, "completed_at") ?? ""));
    expect(stopped.filter((instant) => Number.isNaN(instant))).toEqual([]);
    expect(stopped).toEqual(stopped.toSorted((a, b) => b - a));
    const limited = envelope((await cli("logbook", "--days", "0", "-n", "2", "--json")).stdout);
    expect(limited.items.map((item) => item["uuid"])).toEqual(
      all.slice(0, 2).map((item) => item["uuid"]),
    );
  });

  it("shows one item by its UUID, a prefix of it, or its title", async () => {
    for (const query of [uuid.todoInToday, uuid.todoInToday.slice(0, 8), "To-Do in Today"]) {
      const ran = await cli("show", query);
      expect(ran.code, query).toBe(0);
      expect(lines(ran.stdout).slice(0, 2), query).toEqual([
        "Title:    To-Do in Today",
        `UUID:     ${uuid.todoInToday}`,
      ]);
    }
  });

  it("lists the to-dos and projects a query names when it names several", async () => {
    const ran = await cli("show", "in Today");
    expect(ran.code).toBe(0);
    expect(lines(ran.stdout)[0]).toBe("STATUS   UUID      TITLE");
    expect(rows(ran.stdout).some((row) => row.startsWith("[ ]"))).toBe(true);
    expect(rows(ran.stdout).some((row) => row.startsWith("( )"))).toBe(true);
  });

  it("exits 1 for a query that names nothing, in text and in JSON", async () => {
    const text = await cli("show", "zzznope");
    expect(text.code).toBe(1);
    expect(text.stderr).toBe('Error: no item matches "zzznope"\n');
    const json = await cli("show", "zzznope", "--json");
    expect(json.code).toBe(1);
    expect(record(json.stderr)).toEqual({ error: 'no item matches "zzznope"' });
  });

  it("searches to-dos and projects, and wraps no match in an empty envelope", async () => {
    const empty = await cli("search", "zzznomatch", "--json");
    expect(empty.code).toBe(0);
    expect(empty.stdout).toContain('"items": []');
    expect(envelope(empty.stdout)).toEqual({ items: [], total: 0, page: 1, pages: 1 });
    expect((await cli("search", "Project in Today", "--json")).stdout).toContain(
      '"type": "project"',
    );
  });

  it("hands --db to the backend it opens, which ranks it above THINGSDB", async () => {
    const ran = await cli("inbox", "--db", "elsewhere/main.sqlite");
    expect(ran.code).toBe(0);
    expect(ran.selections).toMatchObject([{ db: "elsewhere/main.sqlite" }]);
  });

  it("refuses a stray argument in Cobra's words", async () => {
    const ran = await cli("inbox", "extra");
    expect(ran.code).toBe(1);
    expect(ran.stderr).toBe('Error: unknown command "extra" for "things3 inbox"\n');
  });

  it("prints text by default", async () => {
    const ran = await cli("inbox");
    expect(ran.code).toBe(0);
    expect(ran.stdout.trimStart().startsWith("{")).toBe(false);
  });

  it.each(["--json", "-j"])("prints JSON with %s", async (flag) => {
    expect(envelope((await cli("inbox", flag)).stdout).total).toBe(count.inbox);
  });

  it.each(["--yaml", "-y"])("prints YAML with %s", async (flag) => {
    expect(yamlNumber((await cli("inbox", flag)).stdout, "total")).toBe(count.inbox);
  });

  it("refuses --json with --yaml, naming both", async () => {
    const ran = await cli("inbox", "--json", "--yaml");
    expect(ran.code).toBe(1);
    expect(ran.stderr).toBe(
      "Error: if any flags in the group [text json yaml] are set none of the others can be; [json yaml] were all set\n",
    );
  });

  it("names the conflicting flags sorted, checking the groups by name, as Cobra does", async () => {
    const ran = await cli("add", "x", "--project", "P", "--area", "A", "--heading", "H");
    expect(ran.code).toBe(1);
    expect(ran.stderr).toBe(
      "Error: if any flags in the group [area heading] are set none of the others can be; [area heading] were all set\n",
    );
    const two = await cli("add", "x", "--project", "P", "--area", "A");
    expect(two.stderr).toBe(
      "Error: if any flags in the group [project area] are set none of the others can be; [area project] were all set\n",
    );
  });

  it("sorts projects by title with --sort title", async () => {
    const list = envelope((await cli("projects", "--all", "--sort", "title", "--json")).stdout);
    const titles = list.items.map((item) => (stringField(item, "title") ?? "").toLowerCase());
    expect(titles.length).toBeGreaterThanOrEqual(2);
    expect(titles).toEqual(titles.toSorted());
  });

  it("selects a page with --page", async () => {
    const first = envelope(
      (await cli("logbook", "--days", "0", "-n", "1", "--page", "1", "--json")).stdout,
    );
    const second = envelope(
      (await cli("logbook", "--days", "0", "-n", "1", "--page", "2", "--json")).stdout,
    );
    expect([first.page, second.page]).toEqual([1, 2]);
    expect([first.items.length, second.items.length]).toEqual([1, 1]);
    expect(first.items[0]?.["uuid"]).not.toBe(second.items[0]?.["uuid"]);
  });

  it("reports the full count of areas under -n", async () => {
    const list = envelope((await cli("areas", "-n", "1", "--json")).stdout);
    expect([list.total, list.items.length, list.pages]).toEqual([count.areas, 1, count.areas]);
  });

  it("ends a paged list of areas with a footer", async () => {
    expect(lines((await cli("areas", "-n", "1")).stdout).at(-1)).toBe(
      "-- 1-1 of 3 (page 1/3) | next: --page 2 | all: --all",
    );
  });

  it("selects the second page of areas", async () => {
    const list = envelope((await cli("areas", "-n", "1", "--page", "2", "--json")).stdout);
    expect([list.page, list.items.length]).toEqual([2, 1]);
  });

  it("pages tags with -n", async () => {
    const list = envelope((await cli("tags", "-n", "2", "--json")).stdout);
    expect([list.total, list.items.length]).toEqual([count.tags, 2]);
  });

  it("groups the root help, and every command has a capitalized summary and examples", async () => {
    const help = (await cli("--help")).stdout;
    for (const group of ["Views:", "Collections:", "Lookup:"]) expect(help).toContain(group);
    const listed = commands.filter((command) => command.name !== "version");
    const described = documented(listed);
    expect(
      described.filter(({ command }) => !/^\p{Lu}/u.test(command.summary)).map(({ path }) => path),
    ).toEqual([]);
    expect(
      described
        .filter(({ command }) => (command.examples ?? []).length === 0)
        .map(({ path }) => path),
    ).toEqual([]);
    expect(listed.filter((command) => command.group === undefined).map(({ name }) => name)).toEqual(
      [],
    );
  });

  it("lists the incomplete projects, every status with --status any, and one area's with --area", async () => {
    const read = fixtureModel();
    const incomplete = read.projects({ status: statusOpen });
    const every = read.projects({});
    const inArea1 = read.projects({ status: statusOpen, area: uuidOf(read.areas(), "Area 1") });
    expect(every.length).toBeGreaterThan(incomplete.length);
    expect(envelope((await cli("projects", "--json")).stdout).total).toBe(incomplete.length);
    expect(envelope((await cli("projects", "--status", "any", "--json")).stdout).total).toBe(
      every.length,
    );
    expect(envelope((await cli("projects", "--area", "Area 1", "--json")).stdout).total).toBe(
      inArea1.length,
    );
  });

  it("exits 1 for an area query that names nothing", async () => {
    const ran = await cli("projects", "--area", "zzznope");
    expect(ran.code).toBe(1);
    expect(ran.stderr).toBe('Error: no item matches "zzznope"\n');
  });

  it("exits 2 for an area query that names several areas, listing them", async () => {
    const text = await cli("projects", "--area", "Area");
    expect(text.code).toBe(2);
    const candidates = candidateLines(
      text.stderr,
      'query "Area" matches 3 items',
      /^ {2}\S{8} {2}area {6}Area \d$/u,
    );
    expect(candidates).toHaveLength(3);
    const json = await cli("projects", "--area", "Area", "--json");
    expect(json.code).toBe(2);
    expect(record(json.stderr)).toMatchObject({
      error: 'query "Area" matches 3 items',
      candidates: [{ type: "area" }, { type: "area" }, { type: "area" }],
    });
  });

  it("leaves the status filter alone under --all", async () => {
    const incomplete = fixtureModel().projects({ status: statusOpen }).length;
    expect(envelope((await cli("projects", "--all", "--json")).stdout).total).toBe(incomplete);
  });

  it.each([
    ["completed", "(x)"],
    ["canceled", "(-)"],
  ])("lists only %s projects with --status", async (status, mark) => {
    const listed = rows((await cli("projects", "--status", status)).stdout);
    expect(listed.length).toBeGreaterThan(0);
    expect(listed.filter((row) => !row.startsWith(mark))).toEqual([]);
  });

  it("refuses an unknown --status", async () => {
    const ran = await cli("projects", "--status", "done");
    expect(ran.code).toBe(1);
    expect(ran.stderr).toBe(
      'Error: invalid --status "done": use incomplete, completed, canceled, or any\n',
    );
  });

  it("shows a project with its reminder, and its to-dos in JSON", async () => {
    const reminder = (6 << 26) | (40 << 20);
    const copy = fixture(
      `UPDATE TMTask SET reminderTime = ${reminder} WHERE uuid = '${uuid.projectInArea1}'`,
    );
    const text = lines((await cliOn(copy, "show", uuid.projectInArea1)).stdout);
    expect(text).toContain("Title:    Project in Area 1");
    expect(text).toContain("Reminder: 06:40");
    const json = record((await cliOn(copy, "show", uuid.projectInArea1, "--json")).stdout);
    expect(Object.keys(json)).toEqual(["project", "todos"]);
  });

  it("prints the list envelope as YAML, every item with its type", async () => {
    const yaml = (await cli("trash", "--yaml")).stdout;
    const entries = yaml.split("\n").filter((line) => line.startsWith("  - "));
    expect(yaml.startsWith("items:\n")).toBe(true);
    expect(entries.length).toBeGreaterThan(0);
    expect(entries.filter((line) => !/^ {2}- type: (?:todo|project)$/u.test(line))).toEqual([]);
    expect(yamlNumber(yaml, "page")).toBe(1);
    expect(yamlNumber(yaml, "pages")).toBeGreaterThanOrEqual(1);
    expect(yamlNumber(yaml, "total")).toBeGreaterThanOrEqual(entries.length);
  });

  it("counts someday, areas, and tags, and lists an area as a line of text", async () => {
    expect(envelope((await cli("someday", "--json")).stdout).total).toBe(
      views.someday(fixtureModel()).length,
    );
    expect(lines((await cli("areas")).stdout)).toContain("- Area 1");
    expect(envelope((await cli("areas", "--json")).stdout).total).toBe(count.areas);
    expect(envelope((await cli("tags", "--json")).stdout).total).toBe(count.tags);
  });

  it("lists deadlines soonest first", async () => {
    const list = envelope((await cli("deadlines", "--json")).stdout);
    const days = list.items.map((item) => stringField(item, "deadline") ?? "");
    expect(days.length).toBeGreaterThanOrEqual(2);
    expect(days).toEqual(days.toSorted());
  });

  it("narrows deadlines with --days, and a window past the last day keeps only dated items", async () => {
    expect(await deadlineWindow()).toEqual({ total: count.deadlines, undated: 0 });
    expect((await deadlineWindow("--days", "1")).total).toBeLessThan(count.deadlines);
    expect(await deadlineWindow("--days", "3000000")).toEqual({
      total: count.deadlines,
      undated: 0,
    });
  });

  it.each(["upcoming", "logbook", "deadlines"])("refuses a negative --days on %s", async (name) => {
    const ran = await cli(name, "--days=-7");
    expect(ran.code).toBe(1);
    expect(ran.stderr).toBe("Error: invalid --days -7: the window must be zero or positive\n");
  });

  it.each(["upcoming", "anytime"])("keeps the JSON of %s a flat list of items", async (name) => {
    const { items } = envelope((await cli(name, "--json")).stdout);
    expect(items.filter((item) => typeof item["uuid"] !== "string" || "header" in item)).toEqual(
      [],
    );
  });

  it("drops no row of anytime when grouping", async () => {
    expect(envelope((await cli("anytime", "--all", "--json")).stdout).total).toBe(
      views.anytime(fixtureModel()).length,
    );
  });

  it("lists ten candidates of an ambiguous query and counts the rest", () => {
    const candidates = Array.from({ length: 15 }, () => ({
      uuid: "abcd1234",
      type: "todo",
      title: "item",
    }));
    const text = lines(errorText(ambiguousError("x", candidates), "text"));
    expect(text.filter((line) => line === "  abcd1234  todo      item")).toHaveLength(10);
    expect(text).toContain("  ... and 5 more");
  });
});

describe("the list pipeline", () => {
  it("lists the repeating series in upcoming at its next occurrence, marked as repeating", async () => {
    expect(lineContaining((await cli("upcoming")).stdout, "N1PJHsbj")).toBe(
      "[ ]      N1PJHsbj  Repeating To-Do | 2040-01-01 | repeats",
    );
  });

  it.each<[string, Item, string]>([
    [
      "a to-do under a heading",
      todoIn({ projectTitle: "Launch", headingTitle: "Docs" }),
      "@Launch / Docs",
    ],
    ["a to-do in a project", todoIn({ projectTitle: "Launch" }), "@Launch"],
    ["a to-do in an area", todoIn({ areaTitle: "Work" }), "@Work"],
    [
      "a to-do in a project of an area",
      todoIn({ projectTitle: "Launch", areaTitle: "Work" }),
      "@Launch",
    ],
    ["a heading without its project", todoIn({ headingTitle: "Docs" }), ""],
    ["a to-do on its own", todoIn({}), ""],
    ["a project in an area", projectIn("Work"), "@Work"],
    ["a project on its own", projectIn(""), ""],
  ])("renders the container of %s", (_name, item, want) => {
    expect(containerOf(item)).toBe(want);
  });

  it("ends a flat row with the to-do's project or area", async () => {
    const logbook = (await cli("logbook", "--days", "0", "--all")).stdout;
    expect(lineContaining(logbook, "5u2yGhP4")).toContain("@Project without Area");
    expect(lineContaining(logbook, "UwNEL2Wd")).toContain("@Area 1");
  });

  it("leaves the container out of anytime's rows, which it groups by", async () => {
    expect(rows((await cli("anytime", "--all")).stdout).filter((row) => row.includes("@"))).toEqual(
      [],
    );
  });

  it.each([
    ["the first page", ["-n", "2"], "-- 1-2 of 4 (page 1/2) | next: --page 2 | all: --all"],
    [
      "a middle page",
      ["-n", "1", "--page", "2"],
      "-- 2-2 of 4 (page 2/4) | next: --page 3 | all: --all",
    ],
    ["the last page", ["-n", "2", "--page", "2"], "-- 3-4 of 4 (page 2/2) | all: --all"],
    ["a page past the end", ["-n", "2", "--page", "3"], "-- 0-0 of 4 (page 3/2) | all: --all"],
  ])("ends %s with its footer", async (_name, args, footer) => {
    const ran = await cli("deadlines", ...args);
    expect(ran.code).toBe(0);
    expect(lines(ran.stdout).at(-1)).toBe(footer);
  });

  it.each([
    ["-n 0", ["-n", "0"]],
    ["--all", ["--all"]],
    ["--json", ["--json"]],
  ])("prints no footer under %s", async (_name, args) => {
    const ran = await cli("deadlines", ...args);
    expect(ran.code).toBe(0);
    expect(ran.stdout).not.toContain("(page ");
  });

  it("encodes a page past the end as an empty items array", async () => {
    const ran = await cli("deadlines", "--json", "-n", "2", "--page", "9");
    expect(ran.code).toBe(0);
    expect(ran.stdout).toContain('"items": []');
    expect(envelope(ran.stdout)).toEqual({ items: [], total: count.deadlines, page: 9, pages: 2 });
  });

  it("pages ten rows by default, in text and in JSON", async () => {
    const text = (await cli("logbook", "--days", "0")).stdout;
    expect(rows(text)).toHaveLength(defaultPageSize);
    expect(lines(text).at(-1)).toBe("-- 1-10 of 22 (page 1/3) | next: --page 2 | all: --all");
    const json = (await cli("logbook", "--days", "0", "--json")).stdout;
    const list = envelope(json);
    expect(list.total).toBeGreaterThan(defaultPageSize);
    expect([list.items.length, list.page]).toEqual([defaultPageSize, 1]);
    expect(json).not.toContain("(page ");
  });

  it("sorts by title with --sort title, and reverses it with --desc", async () => {
    const ascending = await logbookTitles();
    expect(ascending).toEqual(ascending.toSorted());
    const descending = await logbookTitles("--desc");
    expect(descending).toEqual(descending.toSorted().toReversed());
  });

  it.each([
    ["ascending", false],
    ["descending", true],
  ])("sorts by date %s with undated items last", async (_name, desc) => {
    const args = ["anytime", "--all", "--sort", "date", "--json", ...(desc ? ["--desc"] : [])];
    const dates = envelope((await cli(...args)).stdout).items.map(sortDate);
    const dated = dates.filter((date) => date !== undefined);
    expect(dated.length).toBeGreaterThan(0);
    expect(dated.length).toBeLessThan(dates.length);
    expect(dates).toEqual([
      ...dated.toSorted((a, b) => (desc ? b - a : a - b)),
      ...dates.filter((date) => date === undefined),
    ]);
  });

  it("keeps only items with a tag under --tag, ignoring case, and counts what it kept", async () => {
    const { items } = envelope((await cli("anytime", "--tag", "PENDING", "--json")).stdout);
    expect(items).toHaveLength(1);
    expect(items[0]?.["tags"]).toContain("Pending");
    const footer = await cli("anytime", "--tag", "pending", "-n", "1", "--page", "2");
    expect(footer.stdout).toBe("-- 0-0 of 1 (page 2/1) | all: --all\n");
  });

  it("selects a different item on each page of one", async () => {
    const second = envelope((await cli("deadlines", "--json", "-n", "1", "--page", "2")).stdout);
    const third = envelope((await cli("deadlines", "--json", "-n", "1", "--page", "3")).stdout);
    const paging = { total: count.deadlines, pages: count.deadlines };
    expect(second).toMatchObject({ ...paging, page: 2 });
    expect(third).toMatchObject({ ...paging, page: 3 });
    expect([second.items.length, third.items.length]).toEqual([1, 1]);
    expect(second.items[0]?.["uuid"]).not.toBe(third.items[0]?.["uuid"]);
  });

  it.each([
    ["-n 0", ["-n", "0"]],
    ["--all", ["--all"]],
  ])("lists every item on one page under %s", async (_name, args) => {
    const list = envelope((await cli("deadlines", "--json", ...args)).stdout);
    expect([list.page, list.pages, list.total, list.items.length]).toEqual([
      1,
      1,
      count.deadlines,
      count.deadlines,
    ]);
  });

  it.each([
    ["areas", count.areas],
    ["tags", count.tags],
  ])("wraps %s in the list envelope", async (name, want) => {
    const list = envelope((await cli(name, "--json")).stdout);
    expect([list.total, list.items.length, list.page, list.pages]).toEqual([want, want, 1, 1]);
  });
});

describe("writes", () => {
  it("renders a new to-do's title, when, notes, and tags", async () => {
    const url = await dryRunUrl(
      "add",
      "Buy milk",
      "--when",
      "evening",
      "--notes",
      "at the store",
      "--tags",
      "home,errand",
    );
    expect(url.pathname).toBe("/add");
    expect(params(url)).toEqual({
      title: "Buy milk",
      when: "evening",
      notes: "at the store",
      tags: "home,errand",
    });
  });

  it("renders a new to-do's checklist and deadline", async () => {
    const url = await dryRunUrl(
      "add",
      "Plan",
      "--checklist",
      "one",
      "--checklist",
      "two",
      "--deadline",
      "2026-08-01",
    );
    expect(params(url)).toEqual({
      title: "Plan",
      "checklist-items": "one\ntwo",
      deadline: "2026-08-01",
    });
  });

  it("folds a reminder into when", async () => {
    expect(params(await dryRunUrl("add", "Wake", "--reminder", "09:30"))).toEqual({
      title: "Wake",
      when: "today@09:30",
    });
  });

  it("refuses a reminder that is not a time of day", async () => {
    const ran = await cli("add", "Wake", "--reminder", "25:00", "--dry-run");
    expect(ran.code).toBe(1);
    expect(ran.stderr).toBe('Error: invalid reminder "25:00": use HH:MM\n');
  });

  it("places a to-do in the project a query names", async () => {
    const url = await dryRunUrl("add", "Email Bob", "--project", "Project in Area 1");
    expect(params(url)["list-id"]).toBe(uuid.projectInArea1);
  });

  it("exits 2 without a URL when the project query is ambiguous", async () => {
    const ran = await cli("add", "X", "--project", "Project in", "--dry-run");
    expect(ran.code).toBe(2);
    expect(ran.stdout).toBe("");
    const candidates = candidateLines(
      ran.stderr,
      'query "Project in" matches 3 items',
      /^ {2}\S{8} {2}project {3}Project in /u,
    );
    expect(candidates).toHaveLength(3);
  });

  it("refuses --project with --area, naming both", async () => {
    const ran = await cli("add", "X", "--project", "Work", "--area", "Home", "--dry-run");
    expect(ran.code).toBe(1);
    expect(ran.stderr).toContain("project");
    expect(ran.stderr).toContain("area");
  });

  it("accepts the list flags on a write and ignores them", async () => {
    const url = await dryRunUrl("add", "Buy milk", "--page", "3");
    expect(url.pathname).toBe("/add");
    expect(params(url)).toEqual({ title: "Buy milk" });
  });

  it("completes and cancels a to-do by updating it with the app's token", async () => {
    const done = await dryRunUrl("done", "To-Do in Today");
    expect(done.pathname).toBe("/update");
    expect(params(done)).toEqual({
      id: uuid.todoInToday,
      completed: "true",
      "auth-token": authToken,
    });
    const canceled = await dryRunUrl("cancel", "To-Do in Today");
    expect(params(canceled)).toEqual({
      id: uuid.todoInToday,
      canceled: "true",
      "auth-token": authToken,
    });
  });

  // The day of today is the harness clock's: the Go builders read the system clock instead.
  it.each([
    ["evening", "evening"],
    ["someday", "someday"],
    ["anytime", "anytime"],
    ["2026-08-01", "2026-08-01"],
    ["today", "2025-04-01"],
  ])("schedules a to-do for %s", async (when, want) => {
    expect(params(await dryRunUrl("schedule", "To-Do in Today", when))["when"]).toBe(want);
  });

  it("refuses an unknown when, listing the ones it takes", async () => {
    const ran = await cli("schedule", "To-Do in Today", "tdoay", "--dry-run");
    expect(ran.code).toBe(1);
    expect(ran.stderr).toBe(
      'Error: things3: unrecognized when value "tdoay" (expected today, tomorrow, evening, anytime, someday, or yyyy-mm-dd)\n',
    );
  });

  it("moves a to-do into the project a query names", async () => {
    const url = await dryRunUrl("move", "To-Do in Today", "--to", "Project in Today");
    expect(params(url)["list-id"]).toBe(uuidOf(fixtureModel().projects({}), "Project in Today"));
  });

  it.each([
    ["inbox", "Error: the Things URL scheme cannot move items to Inbox; use the Things app\n"],
    ["someday", 'Error: "--to" takes a project or area; use "things3 schedule" for dates\n'],
  ])("refuses to move a to-do to %s", async (to, error) => {
    const ran = await cli("move", "To-Do in Today", "--to", to);
    expect(ran.code).toBe(1);
    expect(ran.stderr).toBe(error);
  });

  it("refuses to move a project into a project", async () => {
    const ran = await cli("move", "Project in Area 1", "--to", "Project in Today");
    expect(ran.code).toBe(1);
    expect(ran.stderr).toBe("Error: a project can only move to an area, not another project\n");
  });

  it.each([
    ["--title", "New title", "title"],
    ["--append-notes", "more", "append-notes"],
    ["--deadline", "2026-08-01", "deadline"],
    ["--add-tags", "urgent", "add-tags"],
  ])("edits with %s", async (flag, value, param) => {
    expect(params(await dryRunUrl("edit", "To-Do in Today", flag, value))[param]).toBe(value);
  });

  it("clears the deadline by sending it empty", async () => {
    expect(params(await dryRunUrl("edit", "To-Do in Today", "--clear-deadline"))).toMatchObject({
      deadline: "",
    });
  });

  it("refuses an edit without a flag", async () => {
    const ran = await cli("edit", "To-Do in Today");
    expect(ran.code).toBe(1);
    expect(ran.stderr).toBe("Error: nothing to edit; pass at least one flag\n");
  });

  it("exits 2 for an ambiguous write target, listing the candidates with a hint", async () => {
    const text = await cli("done", "Project in");
    expect(text.code).toBe(2);
    expect(text.stdout).toBe("");
    expect(text.sent).toEqual([]);
    expect(lines(text.stderr)[0]).toBe('Error: query "Project in" matches 3 items');
    expect(text.stderr).toContain("  project   ");
    expect(lines(text.stderr).at(-1)).toBe(hint);
    const json = await cli("done", "Project in", "--json");
    expect(json.code).toBe(2);
    expect(record(json.stderr)).toMatchObject({
      error: 'query "Project in" matches 3 items',
      candidates: [{ type: "project" }, { type: "project" }, { type: "project" }],
    });
  });

  it.each([
    ["a view", ["today"], "today"],
    ["an item", ["To-Do in Today"], uuid.todoInToday],
    ["today when given nothing", [], "today"],
  ])("opens %s", async (_name, args, id) => {
    const url = await dryRunUrl("open", ...args);
    expect(url.pathname).toBe("/show");
    expect(params(url)).toEqual({ id });
  });

  describe("reporting a write", () => {
    it("prints only the URL of a dry run", async () => {
      expect((await cli("add", "x", "--dry-run")).stdout).toBe("things:///add?title=x\n");
    });

    // Completing a completed to-do changes nothing, so the write is verified without the app.
    it("prints a verified write's item after its verb", async () => {
      const ran = await cli("done", uuid.completedInToday);
      expect(ran.code).toBe(0);
      expect(ran.stdout).toBe("done: [x]      56dtXSk3  Completed To-Do in Today | 2021-03-28\n");
      expect(ran.sent).toEqual([]);
    });

    it("says a write was sent when it is not yet confirmed, with no caveat that repeats it", async () => {
      const ran = await cli("add", "x");
      expect(ran.code).toBe(0);
      expect(ran.stdout).toBe("add: sent to Things (not yet confirmed)\n");
      expect(ran.stderr).toBe("");
      expect(ran.sent).toEqual(["things:///add?title=x"]);
    });

    it("says opened for open", async () => {
      const ran = await cli("open", "today");
      expect(ran.stdout).toBe("opened: today\n");
      expect(ran.opened).toEqual(["things:///show?id=today"]);
    });

    it("reports verified in JSON and YAML, and dry_run for a dry run", async () => {
      expect(record((await cli("done", uuid.completedInToday, "--json")).stdout)).toMatchObject({
        action: "done",
        verified: true,
        item: { uuid: uuid.completedInToday },
      });
      expect(lines((await cli("done", uuid.completedInToday, "--yaml")).stdout)).toContain(
        "verified: true",
      );
      expect(record((await cli("add", "x", "--dry-run", "--json")).stdout)).toEqual({
        action: "add",
        dry_run: true,
        verified: false,
        url: "things:///add?title=x",
      });
    });
  });

  it("renders a new project with its area, deadline, and to-dos", async () => {
    const url = await dryRunUrl(
      "add",
      "project",
      "Website",
      "--area",
      "Area 1",
      "--todos",
      "Flights",
      "--todos",
      "Hotel",
      "--deadline",
      "2026-08-01",
    );
    expect(url.pathname).toBe("/add-project");
    expect(params(url)).toEqual({
      title: "Website",
      "area-id": uuidOf(fixtureModel().areas(), "Area 1"),
      deadline: "2026-08-01",
      "to-dos": "Flights\nHotel",
    });
    const ran = await cli("add", "project", "Website", "--deadline", "not-a-date", "--dry-run");
    expect(ran.code).toBe(1);
    expect(ran.stderr).toBe('Error: invalid deadline "not-a-date": use YYYY-MM-DD\n');
  });

  it("places a to-do under a heading of its project, and needs the project", async () => {
    const url = await dryRunUrl(
      "add",
      "Sub-task",
      "--project",
      "Project in Area 1",
      "--heading",
      "Heading",
    );
    expect(params(url)).toMatchObject({
      "list-id": uuid.projectInArea1,
      "heading-id": uuidOf(fixtureModel().headings({ project: uuid.projectInArea1 }), "Heading"),
    });
    const ran = await cli("add", "X", "--heading", "Heading", "--dry-run");
    expect(ran.code).toBe(1);
    expect(ran.stderr).toBe("Error: --heading requires --project\n");
  });

  it("moves a to-do into an area no project is named after, and a project into an area", async () => {
    const area2 = uuidOf(fixtureModel().areas(), "Area 2");
    const todo = await dryRunUrl("move", "To-Do in Today", "--to", "Area 2");
    expect(params(todo)["list-id"]).toBe(area2);
    const project = await dryRunUrl("move", "Project in Area 1", "--to", "Area 2");
    expect(project.pathname).toBe("/update-project");
    expect(params(project)["area-id"]).toBe(area2);
  });

  it("requires --to to move", async () => {
    const ran = await cli("move", "To-Do in Today");
    expect(ran.code).toBe(1);
    expect(ran.stderr).toBe('Error: required flag(s) "to" not set\n');
  });

  it("completes a project by updating the project", async () => {
    const url = await dryRunUrl("done", "Project in Today");
    expect(url.pathname).toBe("/update-project");
    expect(params(url)).toEqual({
      id: uuidOf(fixtureModel().projects({}), "Project in Today"),
      completed: "true",
      "auth-token": authToken,
    });
  });

  it.each([
    ["--prepend-notes", ["--prepend-notes", "first"], "prepend-notes", "first"],
    ["--clear-notes", ["--clear-notes"], "notes", ""],
    ["an empty --notes, which also clears", ["--notes", ""], "notes", ""],
    ["--clear-tags", ["--clear-tags"], "tags", ""],
    ["--checklist", ["--checklist", "one", "--checklist", "two"], "checklist-items", "one\ntwo"],
    [
      "--append-checklist",
      ["--append-checklist", "Passport"],
      "append-checklist-items",
      "Passport",
    ],
    ["--prepend-checklist", ["--prepend-checklist", "Keys"], "prepend-checklist-items", "Keys"],
    ["--clear-checklist", ["--clear-checklist"], "checklist-items", ""],
    ["--reminder, keeping the scheduled day", ["--reminder", "09:30"], "when", "2021-03-28@09:30"],
  ])("maps %s onto the update", async (_name, flags, param, want) => {
    expect(params(await dryRunUrl("edit", "To-Do in Today", ...flags))[param]).toBe(want);
  });

  it.each([
    ["a checklist on a project", ["Project in Today", "--append-checklist", "x"]],
    ["a reminder without a day", ["To-Do in Anytime", "--reminder", "09:00"]],
    ["notes with clear-notes", ["To-Do in Today", "--notes", "x", "--clear-notes"]],
    ["empty notes with clear-notes", ["To-Do in Today", "--notes", "", "--clear-notes"]],
    [
      "a deadline with clear-deadline",
      ["To-Do in Today", "--deadline", "2026-08-01", "--clear-deadline"],
    ],
    ["a bad reminder", ["To-Do in Today", "--reminder", "9am"]],
  ])("refuses an edit with %s without building a URL", async (_name, args) => {
    const ran = await cli("edit", ...args, "--dry-run");
    expect(ran.code).toBe(1);
    expect(ran.stdout).not.toContain("things://");
  });

  it("folds a reminder into the day a schedule sets, and refuses one without a day", async () => {
    const url = await dryRunUrl("schedule", "To-Do in Today", "2026-08-01", "--reminder", "09:00");
    expect(params(url)["when"]).toBe("2026-08-01@09:00");
    const ran = await cli(
      "schedule",
      "To-Do in Today",
      "someday",
      "--reminder",
      "09:00",
      "--dry-run",
    );
    expect(ran.code).toBe(1);
    expect(ran.stderr).toBe(
      "Error: things3: reminder requires a concrete date, today, tomorrow, or evening (not someday or anytime)\n",
    );
  });

  it("renders a new project's tags, and folds its reminder into when", async () => {
    const url = await dryRunUrl(
      "add",
      "project",
      "Website",
      "--tags",
      "q3, launch",
      "--when",
      "tomorrow",
      "--reminder",
      "08:15",
    );
    expect(params(url)).toMatchObject({ tags: "q3,launch", when: "2025-04-02@08:15" });
  });
});

describe("resolving queries", () => {
  it.each([
    ["a trashed to-do from the trash", "trash", uuid.trashedTodo, "Trashed:  yes"],
    [
      "the repeating series from upcoming",
      "upcoming",
      uuid.template,
      "Series:   the repeating series itself, read-only",
    ],
  ])("shows %s by the UUID the view prints", async (_name, view, id, state) => {
    const short = id.slice(0, 8);
    expect((await cli(view, "--all")).stdout).toContain(short);
    const detail = await cli("show", short);
    expect(detail.code).toBe(0);
    expect(lines(detail.stdout)).toContain(`UUID:     ${id}`);
    expect(lines(detail.stdout)).toContain(state);
  });

  it("prints no deadline for the repeating series", async () => {
    const upcoming = (await cli("upcoming", "--all")).stdout;
    expect(lineContaining(upcoming, uuid.template.slice(0, 8))).not.toContain("due:");
  });

  const readOnly: readonly [string, string][] = [
    [
      uuid.trashedTodo,
      '"Another Deleted Todo" is in the Trash; restore it in Things before changing it',
    ],
    [
      uuid.template,
      '"Repeating To-Do" is a repeating series, which only the Things app itself can change',
    ],
  ];
  it.each(
    readOnly.flatMap(([id, reason]) =>
      [
        ["done", id],
        ["cancel", id],
        ["schedule", id, "today"],
        ["move", id, "--to", "Area 1"],
        ["edit", id, "--title", "x"],
      ].map((args): [string, string[], string] => [args.join(" "), args, reason]),
    ),
  )("refuses %s, explaining why", async (_name, args, reason) => {
    const ran = await cli(...args, "--dry-run");
    expect(ran.code).toBe(1);
    expect(ran.stderr).toBe(`Error: ${reason}\n`);
    expect(ran.stdout).toBe("");
  });

  it.each([uuid.trashedTodo, uuid.template])(
    "still opens %s, since revealing changes nothing",
    async (id) => {
      expect(params(await dryRunUrl("open", id))).toEqual({ id });
    },
  );

  it("writes to the one open item among same-title items", async () => {
    const renamed = `UPDATE TMTask SET title = 'To-Do in Today' WHERE uuid = '${uuid.completedInToday}'`;
    for (const args of [
      ["done", "To-Do in Today"],
      ["schedule", "To-Do in Today", "tomorrow"],
      ["edit", "To-Do in Today", "--add-tags", "Office"],
    ]) {
      const url = await dryRunUrlOn(fixture(renamed), ...args);
      expect(params(url)["id"], args.join(" ")).toBe(uuid.todoInToday);
    }
    expect(params(await dryRunUrl("done", "Repeating To-Do"))["id"]).toBe(uuid.templateInstance);
  });

  it("opens the app's search, but not together with an item or view", async () => {
    const url = await dryRunUrl("open", "--search", "buy milk");
    expect(url.pathname).toBe("/search");
    expect(params(url)).toEqual({ query: "buy milk" });
    const ran = await cli("open", "today", "--search", "milk", "--dry-run");
    expect(ran.code).toBe(1);
    expect(ran.stderr).toBe(
      "Error: --search opens the app's search; it cannot be combined with an item or view\n",
    );
  });

  it("shows a to-do under a heading inside the heading's project and area", async () => {
    const detail = lines((await cli("show", uuid.todoInHeading)).stdout);
    expect(detail).toContain("Project:  Project in Area 1");
    expect(detail).toContain("Area:     Area 1");
    expect(detail).toContain("Heading:  Heading");
    expect((await cli("deadlines", "--all")).stdout).toContain("@Project in Area 1 / Heading");
    const anytime = (await cli("anytime", "--all")).stdout;
    const group = anytime
      .split("\n\n")
      .find((section) => section.startsWith("Project in Area 1\n"));
    expect(group).toContain(uuid.todoInHeading.slice(0, 8));
  });

  it("says how an item repeats, and why a paused series makes no occurrences", async () => {
    for (const id of [uuid.template, uuid.templateInstance]) {
      expect(lines((await cli("show", id)).stdout), id).toContain(
        "Repeats:  every week after completion",
      );
    }
    expect((await cli("upcoming", "--json")).stdout).toContain(
      '"repeat": "every week after completion"',
    );
    const paused = fixture(
      `UPDATE TMTask SET rt1_nextInstanceStartDate = NULL, rt1_instanceCreationPaused = 1 WHERE uuid = '${uuid.template}'`,
    );
    const listing = (await cliOn(paused, "upcoming", "--all")).stdout;
    expect(lineContaining(listing, uuid.template.slice(0, 8))).toMatch(/ \| repeats \(paused\)$/u);
    expect(listing).toContain("No date\n");
  });
});

describe("the mcp command", () => {
  it("is an action with examples, and its flags are its own", async () => {
    const mcp = commands.find((command) => command.name === "mcp");
    const own = ["read-only", "log-level", "max-limit"];
    expect(mcp?.group).toBe("Actions");
    expect(mcp?.examples?.length).toBeGreaterThan(0);
    expect(own.filter((name) => mcp?.flags?.some((flag) => flag.name === name) !== true)).toEqual(
      [],
    );
    expect(globalFlags.filter((flag) => own.includes(flag.name))).toEqual([]);
    expect((await cli("inbox", "--read-only")).code).toBe(1);
  });

  it.each([
    ["debug", "debug"],
    ["info", "info"],
    ["warn", "warn"],
    ["error", "error"],
    ["INFO", "info"],
  ])("serves with --log-level %s", async (name, level) => {
    const ran = await cli("mcp", "--log-level", name);
    expect(ran.code).toBe(0);
    expect(ran.served).toEqual([{ readOnly: false, maxLimit: 0, logLevel: level }]);
  });

  it("refuses an unknown log level", async () => {
    const ran = await cli("mcp", "--log-level", "verbose");
    expect(ran.code).toBe(1);
    expect(ran.stderr).toBe(
      'Error: invalid log level "verbose": use debug, info, warn, or error\n',
    );
    expect(ran.served).toEqual([]);
  });

  it("refuses a negative --max-limit, naming the flag", async () => {
    const ran = await cli("mcp", "--max-limit=-1");
    expect(ran.code).toBe(1);
    expect(ran.stderr).toBe(
      "Error: invalid --max-limit -1: use 0 for the built-in maximum, or a positive page size\n",
    );
    expect(ran.served).toEqual([]);
  });
});

describe("the command line as pflag and Cobra read it", () => {
  it("takes pflag's forms of a flag and its value", async () => {
    for (const forms of [
      ["-n=1"],
      ["-n1"],
      ["-n", "+1"],
      ["--limit=1"],
      ["--all=false", "-n", "1"],
    ]) {
      expect(envelope((await cli("inbox", "--json", ...forms)).stdout).items).toHaveLength(1);
    }
    const all = envelope((await cli("inbox", "-j=true", "--all=true", "-n", "1")).stdout);
    expect(all.items).toHaveLength(count.inbox);
    expect((await cli("logbook", "--days", "-7")).stderr).toBe(
      "Error: invalid --days -7: the window must be zero or positive\n",
    );
  });

  it.each([
    [["--json=yes"], 'invalid argument "yes" for "-j, --json" flag: must be true or false'],
    [["-n", "x"], 'invalid argument "x" for "-n, --limit" flag: must be an integer'],
    [["--bogus"], "unknown flag: --bogus"],
    [["-z"], "unknown shorthand flag: 'z' in -z"],
    [["--tag"], "flag needs an argument: --tag"],
    [["-n"], "flag needs an argument: 'n' in -n"],
  ])("refuses %j in pflag's words", async (flags, message) => {
    expect(await cli("inbox", ...flags)).toMatchObject({ code: 1, stderr: `Error: ${message}\n` });
  });

  it("reports a usage error in the format the command line asks for", async () => {
    expect((await cli("show", "--json")).stderr).toBe('{"error":"accepts 1 arg(s), received 0"}\n');
    expect((await cli("move", "x", "--yaml")).stderr).toBe(
      'error: "required flag(s) \\"to\\" not set"\n',
    );
    expect((await cli("today", "--text", "--json")).stderr).toBe(
      '{"error":"if any flags in the group [text json yaml] are set none of the others can be; [json text] were all set"}\n',
    );
  });

  it("suggests a command close to an unknown one, and refuses one before its help", async () => {
    expect((await cli("todya")).stderr).toBe(
      'Error: unknown command "todya" for "things3"\n\nDid you mean this?\n\ttoday\n\n',
    );
    expect(await cli("bogus", "--help")).toMatchObject({
      code: 1,
      stderr: 'Error: unknown command "bogus" for "things3"\n',
    });
  });

  it("serves help wherever the help command stands, and names a topic it does not know", async () => {
    const help = (await cli("help", "today")).stdout;
    expect(help).toContain("things3 today [flags]");
    for (const args of [
      ["--json", "help", "today"],
      ["-n", "5", "help", "today"],
      ["--db", "elsewhere", "help", "today"],
      ["help", "today", "--json"],
    ]) {
      expect(await cli(...args)).toMatchObject({ code: 0, stdout: help });
    }
    expect((await cli("help", "-h")).stdout).toMatch(
      /^Help provides help for any command in the application\.\n/u,
    );
    const unknown = await cli("help", "bogus");
    expect(unknown.code).toBe(0);
    expect(unknown.stdout).toMatch(
      /^Unknown help topic \[`bogus`\]\nUsage:\n {2}things3 \[command\]\n/u,
    );
  });

  it("states defaults in help and lists flags by name, as pflag did", async () => {
    expect((await cli("logbook", "--help")).stdout).toContain(
      "limit to the last N days (0 = all) (default 30)",
    );
    expect((await cli("mcp", "--help")).stdout).toContain('(default "info")');
    expect((await cli("projects", "--help")).stdout).toContain('(default "incomplete")');
    const root = (await cli("--help")).stdout;
    expect(root).toMatch(/--page int +page number, 1-based \(list commands\) \(default 1\)/u);
    expect(root).toMatch(/--all\[=true\|false\] +show all items/u);
    const flags = root
      .slice(root.indexOf("Flags:"))
      .split("\n")
      .flatMap((line) => /^ +(?:-\w, )? *--([a-z-]+)/u.exec(line)?.[1] ?? []);
    expect(flags).toEqual(flags.toSorted());
  });

  it.each([
    [["add", "x", "--when", ""], "unrecognized when value"],
    [["add", "x", "--deadline", ""], 'invalid deadline "": use YYYY-MM-DD'],
    [["add", "project", "x", "--reminder", ""], 'invalid reminder "": use HH:MM'],
    [["schedule", "To-Do in Today", ""], "unrecognized when value"],
    [["schedule", "To-Do in Today", "today", "--reminder", ""], 'invalid reminder "": use HH:MM'],
    [["edit", "To-Do in Today", "--deadline", ""], 'invalid deadline "": use YYYY-MM-DD'],
  ])("refuses %j, a date or time given empty, as Go did", async (args, message) => {
    const ran = await cli(...args, "--dry-run");
    expect(ran.code).toBe(1);
    expect(ran.stderr).toContain(message);
    expect(ran.stdout).toBe("");
  });

  it("reads a lone empty repeatable value as none, as pflag did", async () => {
    const edit = await cli(
      "edit",
      "To-Do in Inbox with Checklist Items",
      "--checklist",
      "",
      "--dry-run",
    );
    expect(edit).toMatchObject({
      code: 1,
      stderr: "Error: nothing to edit; pass at least one flag\n",
    });
    expect(params(await dryRunUrl("add", "x", "--checklist", ""))).not.toHaveProperty(
      "checklist-items",
    );
    expect(params(await dryRunUrl("add", "project", "x", "--todos", ""))).not.toHaveProperty(
      "to-dos",
    );
  });

  it("escapes in YAML the characters YAML may not hold raw", async () => {
    const copy = fixture(
      `UPDATE TMTask SET title = 'a' || char(146) || 'b' || char(133) || char(127) || char(8232) WHERE uuid = '${uuid.todoInToday}'`,
    );
    const ran = await cliOn(copy, "show", uuid.todoInToday, "--yaml");
    expect(ran.stdout).toContain('title: "a\\u0092b\\u0085\\u007f\\u2028"');
  });
});

describe("shell completion", () => {
  const folder = mkdtempSync(join(tmpdir(), "things3-completion-"));
  writeFileSync(join(folder, "main.sqlite"), "");
  afterAll(() => {
    rmSync(folder, { recursive: true, force: true });
  });

  async function offered(...words: string[]): Promise<string[]> {
    const script = (await cli("completion", "bash")).stdout;
    const probe = [
      script,
      'COMP_WORDS=("$@")',
      "COMP_CWORD=$((${#COMP_WORDS[@]} - 1))",
      "_things3",
      'printf "%s\\n" "${COMPREPLY[@]}"',
    ].join("\n");
    const run = spawnSync("bash", ["-c", probe, "bash", "things3", ...words], {
      cwd: folder,
      encoding: "utf8",
    });
    return run.stdout.split("\n").filter((line) => line !== "");
  }

  it.each([
    [["tod"], ["today"]],
    [
      ["edit", "Buy", "--cl"],
      ["--clear-notes", "--clear-deadline", "--clear-tags", "--clear-checklist"],
    ],
    [
      ["move", "Buy", "--t"],
      ["--to", "--text", "--tag"],
    ],
    [["schedule", "Buy", "today", "--rem"], ["--reminder"]],
    [["--tag", "=", "x", "logbook", "--da"], ["--days"]],
    [["--db", "main.sqlite", "logbook", "--de"], ["--desc"]],
    [["add", ""], ["project"]],
    [["add", "project", "x", "--to"], ["--todos"]],
    [
      ["--backend", ""],
      ["local", "cloud"],
    ],
    [
      ["projects", "--status", "c"],
      ["completed", "canceled"],
    ],
    [["--db", "ma"], ["main.sqlite"]],
    [["--db", "=", "ma"], ["main.sqlite"]],
    [["today", "-n", ""], []],
    [
      ["completion", ""],
      ["bash", "zsh", "fish"],
    ],
  ])("offers for %j what the command takes", async (words, expected) => {
    expect(await offered(...words)).toEqual(expected);
  });

  it("generates scripts for zsh and fish", async () => {
    expect((await cli("completion", "zsh")).stdout).toMatch(/^#compdef things3\n/u);
    const fish = (await cli("completion", "fish")).stdout;
    expect(fish).toContain("complete -c things3 -l db -r -F");
    expect(fish).toContain(
      "complete -c things3 -n '__fish_seen_subcommand_from add; and __fish_seen_subcommand_from project' -l todos",
    );
  });
});
