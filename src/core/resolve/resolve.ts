import { goQuote } from "../quote.ts";
import type { TaskFilter } from "../readmodel/filter.ts";
import { statusOpen } from "../readmodel/model.ts";
import type { Area, Heading, Item, Project, Todo } from "../readmodel/model.ts";
import type { ReadModel } from "../readmodel/store.ts";

/** Match is one item a query names: a to-do, a project, an area, or a heading. */
export type Match =
  | { readonly kind: "todo"; readonly todo: Todo }
  | { readonly kind: "project"; readonly project: Project }
  | { readonly kind: "area"; readonly area: Area }
  | { readonly kind: "heading"; readonly heading: Heading };

/** Preference picks between open and closed matches of the same title: reopening looks for the closed one. */
export type Preference = "open" | "closed";

/** NotFoundError reports a query that names nothing. */
export class NotFoundError extends Error {
  readonly query: string;

  constructor(query: string) {
    super(`no item matches ${JSON.stringify(query)}`);
    this.query = query;
  }
}

/** AmbiguousError reports a query that names several items, after narrowing. */
export class AmbiguousError extends Error {
  readonly query: string;
  readonly matches: readonly Match[];

  constructor(query: string, matches: readonly Match[]) {
    super(`query ${JSON.stringify(query)} matches ${matches.length} items`);
    this.query = query;
    this.matches = matches;
  }
}

const uuidPrefixMinBytes = 4;
const encoder = new TextEncoder();

/** matchUuid returns the identifier of a match. */
export function matchUuid(match: Match): string {
  return matchEntity(match).uuid;
}

/** matchTitle returns the title of a match. */
export function matchTitle(match: Match): string {
  return matchEntity(match).title;
}

function matchEntity(match: Match): { readonly uuid: string; readonly title: string } {
  if (match.kind === "todo") return match.todo;
  if (match.kind === "project") return match.project;
  if (match.kind === "area") return match.area;
  return match.heading;
}

/** isOpen reports an incomplete to-do or project; areas and headings are always open. */
export function isOpen(match: Match): boolean {
  if (match.kind === "todo") return match.todo.status === statusOpen;
  if (match.kind === "project") return match.project.status === statusOpen;
  return true;
}

/** isTrashed reports a to-do or project in the Trash. */
export function isTrashed(match: Match): boolean {
  if (match.kind === "todo") return match.todo.trashed;
  if (match.kind === "project") return match.project.trashed;
  return false;
}

/** isTemplate reports a repeating series. */
export function isTemplate(match: Match): boolean {
  if (match.kind === "todo") return match.todo.template;
  if (match.kind === "project") return match.project.template;
  return false;
}

/** isLive reports an item that can be changed: neither trashed nor a repeating series. */
export function isLive(match: Match): boolean {
  return !isTrashed(match) && !isTemplate(match);
}

/**
 * resolve returns every to-do and project a query names, best first. The tiers stop at the first that matches:
 * a full identifier, a prefix of four or more bytes, then titles, where exact titles beat substrings.
 * Identifiers also reach trashed items and series; titles reach live items only.
 */
export function resolve(model: ReadModel, query: string): Match[] {
  const identity: TaskFilter = { trash: "any", templates: "any" };
  let matches = lookup(model, { ...identity, uuid: query });
  if (matches.length > 0) return rank(matches);
  if (encoder.encode(query).length >= uuidPrefixMinBytes) {
    matches = lookup(model, { ...identity, uuidPrefix: query });
    if (matches.length > 0) return rank(matches);
  }
  const all = lookup(model, { title: query });
  const exact = exactTitle(all, query);
  return rank(exact.length > 0 ? exact : all);
}

/** resolveOne narrows resolve to one match: live items first, then the preferred state. */
export function resolveOne(model: ReadModel, query: string, prefer: Preference): Match {
  return pick(query, resolve(model, query), prefer);
}

/** resolveProject resolves a query to one live project, open or closed. */
export function resolveProject(model: ReadModel, query: string): Project {
  let projects = model.projects({ uuid: query });
  if (projects.length === 0 && encoder.encode(query).length >= uuidPrefixMinBytes) {
    projects = model.projects({ uuidPrefix: query });
  }
  let matches = toMatches([], projects);
  if (matches.length === 0) {
    matches = toMatches([], model.projects({ title: query }));
    const exact = exactTitle(matches, query);
    if (exact.length > 0) matches = exact;
  }
  const match = pick(query, rank(matches), "open");
  if (match.kind !== "project") throw new NotFoundError(query);
  return match.project;
}

/** resolveArea resolves a query to one area by identifier, exact title, or title substring. */
export function resolveArea(model: ReadModel, query: string): Area {
  const hits = tiered(model.areas(), query);
  const match = pick(
    query,
    hits.map((area) => ({ kind: "area", area })),
    "open",
  );
  if (match.kind !== "area") throw new NotFoundError(query);
  return match.area;
}

/** resolveHeading resolves a query to one heading of a project. */
export function resolveHeading(model: ReadModel, projectUuid: string, query: string): Heading {
  const hits = tiered(model.headings({ project: projectUuid }), query);
  const match = pick(
    query,
    hits.map((heading) => ({ kind: "heading", heading })),
    "open",
  );
  if (match.kind !== "heading") throw new NotFoundError(query);
  return match.heading;
}

function lookup(model: ReadModel, filter: TaskFilter): Match[] {
  return toMatches(model.todos(filter), model.projects(filter));
}

function toMatches(todos: readonly Todo[], projects: readonly Project[]): Match[] {
  return [
    ...todos.map((todo): Match => ({ kind: "todo", todo })),
    ...projects.map((project): Match => ({ kind: "project", project })),
  ];
}

function exactTitle(matches: readonly Match[], title: string): Match[] {
  return matches.filter((match) => equalFold(matchTitle(match), title));
}

function rank(matches: readonly Match[]): Match[] {
  return matches.toSorted(
    (a, b) =>
      first(isLive(a), isLive(b)) ||
      first(isOpen(a), isOpen(b)) ||
      first(a.kind === "todo", b.kind === "todo"),
  );
}

function first(a: boolean, b: boolean): number {
  return Number(b) - Number(a);
}

function pick(query: string, matches: readonly Match[], prefer: Preference): Match {
  let kept = matches;
  for (const want of [isLive, (match: Match) => isOpen(match) === (prefer === "open")]) {
    const narrowed = kept.filter(want);
    if (narrowed.length > 0) kept = narrowed;
  }
  const [only] = kept;
  if (only === undefined) throw new NotFoundError(query);
  if (kept.length > 1) throw new AmbiguousError(query, kept);
  return only;
}

function tiered<T extends { readonly uuid: string; readonly title: string }>(
  items: readonly T[],
  query: string,
): T[] {
  const byUuid: T[] = [];
  const byExact: T[] = [];
  const bySubstring: T[] = [];
  const lower = query.toLowerCase();
  for (const item of items) {
    if (item.uuid === query) byUuid.push(item);
    else if (equalFold(item.title, query)) byExact.push(item);
    else if (item.title.toLowerCase().includes(lower)) bySubstring.push(item);
  }
  if (byUuid.length > 0) return byUuid;
  return byExact.length > 0 ? byExact : bySubstring;
}

/** equalFold compares two strings ignoring case, one code point at a time, as Go's strings.EqualFold does. */
export function equalFold(a: string, b: string): boolean {
  const left = Array.from(a);
  const right = Array.from(b);
  return (
    left.length === right.length && left.every((char, i) => fold(char) === fold(right[i] ?? ""))
  );
}

function fold(char: string): string {
  const lower = char.toLowerCase();
  const upperLower = char.toUpperCase().toLowerCase();
  // A code point whose case mapping expands, such as the sharp s, only equals itself.
  return Array.from(upperLower).length === 1
    ? upperLower
    : Array.from(lower).length === 1
      ? lower
      : char;
}

/** ReadOnlyError reports a write target that may not be changed: a trashed item or a repeating series. */
export class ReadOnlyError extends Error {}

/** checkWritable refuses a write target in the Trash or one that is a repeating series. */
export function checkWritable(item: Item): void {
  if (item.trashed) {
    throw new ReadOnlyError(
      `${goQuote(item.title)} is in the Trash; restore it in Things before changing it`,
    );
  }
  if (item.template) {
    throw new ReadOnlyError(
      `${goQuote(item.title)} is a repeating series, which only the Things app itself can change`,
    );
  }
}

/**
 * resolveTarget resolves the target of a write: exactly one to-do or project, and one that may be changed. A
 * to-do comes back with its checklist, the state a write is later confirmed against.
 */
export function resolveTarget(model: ReadModel, query: string, prefer: Preference): Item {
  const match = resolveOne(model, query, prefer);
  if (match.kind !== "todo" && match.kind !== "project") throw new NotFoundError(query);
  const item = match.kind === "todo" ? match.todo : match.project;
  checkWritable(item);
  if (item.type === "project") return item;
  const [todo] = model.todos(
    { uuid: item.uuid, trash: "any", templates: "any", limit: 1 },
    { checklist: true },
  );
  return todo ?? item;
}
