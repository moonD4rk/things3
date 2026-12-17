import { goQuote } from "../../../core/quote.ts";
import type { Calendar } from "../../../core/readmodel/calendar.ts";
import { startName, statusName, stoppedAt } from "../../../core/readmodel/model.ts";
import type { Item, Project, Todo } from "../../../core/readmodel/model.ts";
import { repeatText } from "../../../core/readmodel/repeat.ts";

/** Format is the output format the --text, --json, and --yaml switches select. */
export type Format = "text" | "json" | "yaml";

/** shortUuid is the first eight characters of an identifier, as rows show it. */
export function shortUuid(uuid: string): string {
  return uuid.length > 8 ? uuid.slice(0, 8) : uuid;
}

/** itemLine renders one row: STATUS UUID TITLE [| date] [| @container] [| #tags] [| repeats]. */
export function itemLine(item: Item, calendar: Calendar, container = true): string {
  const segments = [
    `${statusMark(item).padEnd(8)} ${shortUuid(item.uuid).padEnd(9)} ${item.title}`,
    relevantDate(item, calendar),
    container ? containerOf(item) : "",
    tagText(item.tags),
    repeatMarker(item),
  ];
  return segments.filter((segment) => segment !== "").join(" | ");
}

/** listHeader is the column header above a flat list of rows. */
export const listHeader = "STATUS   UUID      TITLE";

// A to-do's checkbox is square and a project's round, as in the app, so a mixed list needs no type column.
function statusMark(item: Item): string {
  return item.type === "project" ? `(${statusFill(item.status)})` : checkbox(item.status);
}

function checkbox(status: number): string {
  return `[${statusFill(status)}]`;
}

function statusFill(status: number): string {
  const name = statusName(status);
  if (name === "completed") return "x";
  if (name === "canceled") return "-";
  return " ";
}

// A row shows when the item was closed, else its deadline, else the day it is scheduled for.
function relevantDate(item: Item, calendar: Calendar): string {
  const stopped = stoppedAt(item);
  if (stopped !== undefined) return calendar.dayOf(stopped);
  if (item.deadline !== undefined) return `due:${item.deadline}`;
  return item.startDate ?? "";
}

/** containerOf is the "@Project / Heading" or "@Area" segment of a row, or "" for an item on its own. */
export function containerOf(item: Item): string {
  if (item.type === "project" || item.projectTitle === "") {
    return item.areaTitle === "" ? "" : `@${item.areaTitle}`;
  }
  if (item.headingTitle === "") return `@${item.projectTitle}`;
  return `@${item.projectTitle} / ${item.headingTitle}`;
}

function tagText(tags: readonly string[]): string {
  return tags.length === 0 ? "" : `#${tags.join(" #")}`;
}

// A repeating item is flagged, with the reason a series makes no occurrences when it is paused or has ended.
function repeatMarker(item: Item): string {
  if (!item.repeating) return "";
  if (item.repeat?.paused === true) return "repeats (paused)";
  if (item.repeat?.ended === true) return "repeats (ended)";
  return "repeats";
}

/** todoDetail renders one to-do in full, as show prints it. */
export function todoDetail(todo: Todo, calendar: Calendar): string {
  const lines = [...headLines(todo)];
  if (todo.projectTitle !== "") lines.push(`Project:  ${todo.projectTitle}`);
  if (todo.areaTitle !== "") lines.push(`Area:     ${todo.areaTitle}`);
  if (todo.headingTitle !== "") lines.push(`Heading:  ${todo.headingTitle}`);
  lines.push(...tailLines(todo, calendar));
  if (todo.checklist.length > 0) {
    lines.push(
      "",
      "Checklist:",
      ...todo.checklist.map((line) => `  ${checkbox(line.status)} ${line.title}`),
    );
  }
  return `${lines.join("\n")}\n`;
}

/** projectDetail renders one project in full, as show prints it. */
export function projectDetail(project: Project, calendar: Calendar): string {
  const lines = [...headLines(project)];
  if (project.areaTitle !== "") lines.push(`Area:     ${project.areaTitle}`);
  lines.push(...tailLines(project, calendar));
  return `${lines.join("\n")}\n`;
}

function headLines(item: Item): string[] {
  const lines = [
    `Title:    ${item.title}`,
    `UUID:     ${item.uuid}`,
    `Status:   ${statusName(item.status)}`,
    `Start:    ${startName(item.start)}`,
  ];
  if (item.trashed) lines.push("Trashed:  yes");
  if (item.repeating) {
    lines.push(`Repeats:  ${item.repeat === undefined ? "yes" : repeatText(item.repeat)}`);
    if (item.template) lines.push("Series:   the repeating series itself, read-only");
  }
  return lines;
}

function tailLines(item: Item, calendar: Calendar): string[] {
  const lines: string[] = [];
  if (item.tags.length > 0) lines.push(`Tags:     ${tagText(item.tags)}`);
  if (item.startDate !== undefined) lines.push(`When:     ${item.startDate}`);
  if (item.deadline !== undefined) lines.push(`Deadline: ${item.deadline}`);
  if (item.reminder !== undefined) lines.push(`Reminder: ${item.reminder}`);
  if (item.completedAt !== undefined) lines.push(`Done:     ${calendar.dayOf(item.completedAt)}`);
  if (item.canceledAt !== undefined) lines.push(`Canceled: ${calendar.dayOf(item.canceledAt)}`);
  if (item.notes !== "") lines.push("", "Notes:", item.notes);
  return lines;
}

/** encode writes a value as indented JSON or as YAML, ending in a newline. */
export function encode(value: unknown, format: "json" | "yaml"): string {
  return format === "json" ? `${JSON.stringify(value, null, 2)}\n` : toYaml(value);
}

/** toYaml writes JSON-shaped data as block YAML; a string that could read as anything else is quoted. */
export function toYaml(value: unknown): string {
  return `${yamlLines(value, "").join("\n")}\n`;
}

function yamlLines(value: unknown, indent: string): string[] {
  if (Array.isArray(value)) {
    if (value.length === 0) return [`${indent}[]`];
    return value.flatMap((entry: unknown) => {
      const [first = "", ...rest] = yamlLines(entry, `${indent}  `);
      return [`${indent}- ${first.trimStart()}`, ...rest];
    });
  }
  if (isPlainObject(value)) {
    const entries = Object.entries(value).filter(([, entry]) => entry !== undefined);
    if (entries.length === 0) return [`${indent}{}`];
    return entries.flatMap(([key, entry]) => {
      if (!isCollection(entry)) return [`${indent}${key}: ${yamlScalar(entry)}`];
      const nested = yamlLines(entry, `${indent}  `);
      nested.unshift(`${indent}${key}:`);
      return nested;
    });
  }
  return [`${indent}${yamlScalar(value)}`];
}

function isCollection(value: unknown): boolean {
  if (Array.isArray(value)) return value.length > 0;
  return isPlainObject(value) && Object.values(value).some((entry) => entry !== undefined);
}

function isPlainObject(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const plain = /^[A-Za-z_][\w./-]*(?: [\w./-]+)*$/u;
const reserved = new Set(["true", "false", "yes", "no", "on", "off", "null", "y", "n"]);

function yamlScalar(value: unknown): string {
  if (value === null || value === undefined) return "null";
  if (typeof value === "boolean" || typeof value === "number") return String(value);
  if (Array.isArray(value)) return "[]";
  if (typeof value !== "string") return "{}";
  return plain.test(value) && !reserved.has(value.toLowerCase()) ? value : quoted(value);
}

// YAML leaves fewer characters unescaped than JSON: DEL, the C1 controls, the line separators, and noncharacters.
const unprintable = /[\u007f-\u009f\u2028\u2029\ufffe\uffff]/gu;

function quoted(text: string): string {
  return JSON.stringify(text).replace(
    unprintable,
    (character) => `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
}

/** Candidate is one row of an ambiguity report. */
export interface Candidate {
  readonly uuid: string;
  readonly type: string;
  readonly title: string;
}

/** CliError is a failure with its exit code: 2 for an ambiguous query, which carries the candidates; 1 otherwise. */
export class CliError extends Error {
  readonly exitCode: number;
  readonly candidates: readonly Candidate[];

  constructor(message: string, exitCode = 1, candidates: readonly Candidate[] = []) {
    super(message);
    this.exitCode = exitCode;
    this.candidates = candidates;
  }
}

/** notFoundError is the failure of a query that names nothing. */
export function notFoundError(query: string): CliError {
  return new CliError(`no item matches ${goQuote(query)}`);
}

/** ambiguousError is the failure of a query that names several items. */
export function ambiguousError(query: string, candidates: readonly Candidate[]): CliError {
  return new CliError(`query ${goQuote(query)} matches ${candidates.length} items`, 2, candidates);
}

const maxCandidates = 10;

/** errorText renders a failure for standard error in the selected format. */
export function errorText(error: CliError | Error, format: Format): string {
  const candidates = error instanceof CliError ? error.candidates : [];
  if (format !== "text") {
    const payload = { error: error.message, ...(candidates.length > 0 ? { candidates } : {}) };
    return format === "json" ? `${JSON.stringify(payload)}\n` : toYaml(payload);
  }
  const lines = [`Error: ${error.message}`];
  if (candidates.length > 0) {
    for (const candidate of candidates.slice(0, maxCandidates)) {
      lines.push(`  ${candidate.uuid.padEnd(8)}  ${candidate.type.padEnd(8)}  ${candidate.title}`);
    }
    if (candidates.length > maxCandidates) {
      lines.push(`  ... and ${candidates.length - maxCandidates} more`);
    }
    lines.push(
      "hint: rerun with a UUID from the list as the query (a prefix of 4 or more characters also works)",
    );
  }
  return `${lines.join("\n")}\n`;
}
