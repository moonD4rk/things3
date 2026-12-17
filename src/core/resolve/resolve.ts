import type { TaskFilter } from "../readmodel/filter.ts";
import type { Area, Heading, Item, Project } from "../readmodel/model.ts";
import type { ReadModel } from "../readmodel/store.ts";

/** One object a query names: a to-do, a project, an area, or a heading. */
export type Match = Item | Area | Heading;

/** Picks between open and closed matches of the same title: reopening looks for the closed one. */
export type Preference = "open" | "closed";

/** Thrown when a query names nothing. */
export class NotFoundError extends Error {
  override name = "NotFoundError";
  readonly query: string;

  constructor(query: string) {
    super(`no item matches ${JSON.stringify(query)}`);
    this.query = query;
  }
}

/** Thrown when a query still names several objects after narrowing. */
export class AmbiguousError extends Error {
  override name = "AmbiguousError";
  readonly query: string;
  readonly matches: readonly Match[];

  constructor(query: string, matches: readonly Match[]) {
    super(`${JSON.stringify(query)} matches ${matches.length} items`);
    this.query = query;
    this.matches = matches;
  }
}

// Identifiers are ASCII, so a prefix is measured in characters.
const uuidPrefixMinLength = 4;

/**
 * Returns every to-do and project a query names, best first. The tiers stop at the first that matches:
 * a full identifier, a prefix of four or more characters, then titles, where exact titles beat substrings.
 * Identifiers also reach trashed items and series; titles reach live items only.
 */
export function resolve(model: ReadModel, query: string): Item[] {
  const identity: TaskFilter = { trash: "any", templates: "any" };
  let matches = lookup(model, { ...identity, uuid: query });
  if (matches.length > 0) return rank(matches);
  if (query.length >= uuidPrefixMinLength) {
    matches = lookup(model, { ...identity, uuidPrefix: query });
    if (matches.length > 0) return rank(matches);
  }
  const all = lookup(model, { title: query });
  const exact = exactTitle(all, query);
  return rank(exact.length > 0 ? exact : all);
}

/** Narrows resolve to one item: live items first, then the preferred state. */
export function resolveOne(model: ReadModel, query: string, prefer: Preference): Item {
  return pick(query, resolve(model, query), prefer);
}

/** Returns the live projects a query names, best first, by the tiers of resolve. */
export function projectMatches(model: ReadModel, query: string): Project[] {
  let projects = model.projects({ uuid: query });
  if (projects.length === 0 && query.length >= uuidPrefixMinLength) {
    projects = model.projects({ uuidPrefix: query });
  }
  if (projects.length === 0) {
    projects = model.projects({ title: query });
    const exact = exactTitle(projects, query);
    if (exact.length > 0) projects = exact;
  }
  return rank(projects);
}

/** Returns the one project a query names, open or closed, or undefined when it names none. */
export function findProject(model: ReadModel, query: string): Project | undefined {
  return choose(query, projectMatches(model, query), "open");
}

/** Resolves a query to one project, open or closed. */
export function resolveProject(model: ReadModel, query: string): Project {
  return found(query, findProject(model, query));
}

/** Returns the one area a query names by identifier, exact title, or title substring, if any. */
export function findArea(model: ReadModel, query: string): Area | undefined {
  return choose(query, tiered(model.areas(), query), "open");
}

/** Resolves a query to one area by identifier, exact title, or title substring. */
export function resolveArea(model: ReadModel, query: string): Area {
  return found(query, findArea(model, query));
}

/** Resolves a query to one heading of a project. */
export function resolveHeading(model: ReadModel, projectUuid: string, query: string): Heading {
  return found(
    query,
    choose(query, tiered(model.headings({ project: projectUuid }), query), "open"),
  );
}

function lookup(model: ReadModel, filter: TaskFilter): Item[] {
  return [...model.todos(filter), ...model.projects(filter)];
}

function exactTitle<T extends Match>(matches: readonly T[], title: string): T[] {
  return matches.filter((match) => equalFold(match.title, title));
}

function isOpen(match: Match): boolean {
  return match.type === "area" || match.type === "heading" || match.status === "incomplete";
}

function isLive(match: Match): boolean {
  return match.type === "area" || match.type === "heading" || !(match.trashed || match.template);
}

function rank<T extends Match>(matches: readonly T[]): T[] {
  return matches.toSorted(
    (a, b) =>
      first(isLive(a), isLive(b)) ||
      first(isOpen(a), isOpen(b)) ||
      first(a.type === "todo", b.type === "todo"),
  );
}

function first(a: boolean, b: boolean): number {
  return Number(b) - Number(a);
}

function pick<T extends Match>(query: string, matches: readonly T[], prefer: Preference): T {
  return found(query, choose(query, matches, prefer));
}

// Narrows to live matches, then to the preferred state, keeping the previous set when a step would empty it.
function choose<T extends Match>(
  query: string,
  matches: readonly T[],
  prefer: Preference,
): T | undefined {
  let kept = matches;
  for (const want of [isLive, (match: Match) => isOpen(match) === (prefer === "open")]) {
    const narrowed = kept.filter(want);
    if (narrowed.length > 0) kept = narrowed;
  }
  if (kept.length > 1) throw new AmbiguousError(query, kept);
  return kept[0];
}

function found<T>(query: string, match: T | undefined): T {
  if (match === undefined) throw new NotFoundError(query);
  return match;
}

function tiered<T extends Match>(items: readonly T[], query: string): T[] {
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

/** Compares two strings ignoring case, one code point at a time. */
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

/** Thrown for a write target that may not be changed: a trashed item or a repeating series. */
export class ReadOnlyError extends Error {
  override name = "ReadOnlyError";
}

/** Refuses a write target in the Trash or one that is a repeating series. */
export function checkWritable(item: Item): void {
  if (item.trashed) {
    throw new ReadOnlyError(
      `${JSON.stringify(item.title)} is in the Trash; restore it in Things before changing it`,
    );
  }
  if (item.template) {
    throw new ReadOnlyError(
      `${JSON.stringify(item.title)} is a repeating series, which only the Things app itself can change`,
    );
  }
}

/**
 * Resolves the target of a write: exactly one to-do or project, and one that may be changed. A
 * to-do comes back with its checklist, the state a write is later confirmed against.
 */
export function resolveTarget(model: ReadModel, query: string, prefer: Preference): Item {
  const item = resolveOne(model, query, prefer);
  checkWritable(item);
  if (item.type === "project") return item;
  const [todo] = model.todos(
    { uuid: item.uuid, trash: "any", templates: "any", limit: 1 },
    { checklist: true },
  );
  return todo ?? item;
}
