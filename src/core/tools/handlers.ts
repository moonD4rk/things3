import type { Backend } from "../backend.ts";
import { isStatus } from "../readmodel/model.ts";
import type { Item, Project, Status, Todo } from "../readmodel/model.ts";
import { view } from "../readmodel/views.ts";
import type { ViewName } from "../readmodel/views.ts";
import { equalFold, resolveArea, resolveOne, resolveProject } from "../resolve/resolve.ts";
import { listIds, searchUrl, showUrl } from "../scheme/url.ts";
import type { ListName } from "../scheme/url.ts";
import { areaOutput, headingRef, itemOutput, shortenNotes, tagOutput } from "./convert.ts";
import { executionFailed, invalidInput, notFound, resolutionError } from "./result.ts";
import type {
  AreaOutput,
  GetResult,
  ItemOutput,
  OpenResult,
  PageResult,
  TagOutput,
  ToolError,
} from "./result.ts";
import type { PageLimits } from "./schemas.ts";

/** What every handler runs against. */
export interface ToolContext {
  readonly backend: Backend;
  readonly limits: PageLimits;
}

/** The paging every list accepts. */
export interface PageInput {
  readonly limit?: number;
  readonly page?: number;
}

/** The input of list_todos. */
export interface ListTodosInput extends PageInput {
  readonly view: ViewName;
  readonly project?: string;
  readonly area?: string;
  readonly tag?: string;
  readonly days?: number | null;
}

/** The input of list_projects. */
export interface ListProjectsInput extends PageInput {
  readonly area?: string;
  readonly tag?: string;
  readonly status?: string;
}

/** The input of search. */
export interface SearchInput extends PageInput {
  readonly query: string;
  readonly type?: string;
  readonly status?: string;
  readonly tag?: string;
}

/** The input of get. */
export interface GetInput {
  readonly id: string;
}

/** The input of open; exactly one field must be set. */
export interface OpenInput {
  readonly target?: string;
  readonly view?: ListName;
  readonly query?: string;
}

/** Lists a sidebar view, narrowed to a project, an area, or a tag. */
export function listTodos(context: ToolContext, input: ListTodosInput): PageResult<ItemOutput> {
  const days = input.days ?? undefined;
  if (days !== undefined) {
    if (input.view !== "upcoming" && input.view !== "logbook" && input.view !== "deadlines") {
      return pageError(
        invalidInput("days is only valid for the upcoming, logbook, and deadlines views"),
      );
    }
    if (days < 0) return pageError(invalidInput("days must be zero or positive"));
  }
  const { model } = context.backend;
  let project: string | undefined;
  let area: string | undefined;
  if (nonEmpty(input.project)) {
    const query = input.project;
    const resolved = attempt(query, () => resolveProject(model, query));
    if ("error" in resolved) return pageError(resolved.error);
    project = resolved.value.uuid;
  }
  if (nonEmpty(input.area)) {
    const query = input.area;
    const resolved = attempt(query, () => resolveArea(model, query));
    if ("error" in resolved) return pageError(resolved.error);
    area = resolved.value.uuid;
  }
  let items = view(model, input.view, days).filter(
    (item) =>
      (project === undefined || (item.type === "todo" && item.project?.uuid === project)) &&
      (area === undefined || item.area?.uuid === area),
  );
  if (nonEmpty(input.tag)) items = tagged(items, input.tag);
  const calendar = model.calendar;
  return pageOf(
    items.map((item) => itemOutput(item, calendar)),
    input,
    context.limits,
    shortenNotes,
  );
}

/** Lists projects by status, narrowed to an area or a tag. */
export function listProjects(
  context: ToolContext,
  input: ListProjectsInput,
): PageResult<ItemOutput> {
  const { model } = context.backend;
  let area: string | undefined;
  if (nonEmpty(input.area)) {
    const query = input.area;
    const resolved = attempt(query, () => resolveArea(model, query));
    if ("error" in resolved) return pageError(resolved.error);
    area = resolved.value.uuid;
  }
  const status = statusFilter(input.status ?? "incomplete");
  let projects: Project[] = model.projects({
    ...(status === undefined ? {} : { status }),
    ...(area === undefined ? {} : { area }),
  });
  if (nonEmpty(input.tag)) projects = tagged(projects, input.tag);
  return pageOf(
    projects.map((project) => itemOutput(project, model.calendar)),
    input,
    context.limits,
    shortenNotes,
  );
}

/** Lists the areas in sidebar order. */
export function listAreas(context: ToolContext, input: PageInput): PageResult<AreaOutput> {
  return pageOf(context.backend.model.areas().map(areaOutput), input, context.limits);
}

/** Lists the tags in sidebar order. */
export function listTags(context: ToolContext, input: PageInput): PageResult<TagOutput> {
  return pageOf(context.backend.model.tags().map(tagOutput), input, context.limits);
}

/** Finds to-dos, then projects, whose title or notes contain the query. */
export function search(context: ToolContext, input: SearchInput): PageResult<ItemOutput> {
  const { model } = context.backend;
  const status = statusFilter(input.status ?? "any");
  const filter = { search: input.query, ...(status === undefined ? {} : { status }) };
  const kind = input.type ?? "any";
  const items: Item[] = [];
  if (kind !== "project") {
    const todos: Todo[] = model.todos(filter);
    items.push(...(nonEmpty(input.tag) ? tagged(todos, input.tag) : todos));
  }
  if (kind !== "todo") {
    const projects = model.projects(filter);
    items.push(...(nonEmpty(input.tag) ? tagged(projects, input.tag) : projects));
  }
  return pageOf(
    items.map((item) => itemOutput(item, model.calendar)),
    input,
    context.limits,
    shortenNotes,
  );
}

/** Looks up one to-do or project; a project brings its open to-dos and headings. */
export function get(context: ToolContext, input: GetInput): GetResult {
  const { model } = context.backend;
  const resolved = attempt(input.id, () => resolveOne(model, input.id, "open"));
  if ("error" in resolved) return { success: false, error: resolved.error };
  const match = resolved.value;
  if (match.type === "project") {
    const project = match;
    // The to-dos of a trashed project are hidden from every live query.
    const todos = model.todos({
      project: project.uuid,
      status: "incomplete",
      ...(project.trashed ? { trash: "any" } : {}),
    });
    const headings = model.headings({ project: project.uuid });
    const nested = shortenNotes(todos.map((todo) => itemOutput(todo, model.calendar)));
    return {
      success: true,
      item: itemOutput(project, model.calendar),
      ...(nested.length === 0 ? {} : { todos: nested }),
      ...(headings.length === 0 ? {} : { headings: headings.map(headingRef) }),
    };
  }
  const [todo] = model.todos(
    { uuid: match.uuid, trash: "any", templates: "any", limit: 1 },
    { checklist: true },
  );
  if (todo === undefined) return { success: false, error: notFound(input.id) };
  return { success: true, item: itemOutput(todo, model.calendar) };
}

/** Builds the link to an item, a list, or a search, and follows it where the backend can. */
export async function open(context: ToolContext, input: OpenInput): Promise<OpenResult> {
  const given = [input.target, input.view, input.query].filter((value) => nonEmpty(value));
  if (given.length !== 1) {
    return {
      success: false,
      verified: false,
      error: invalidInput("provide exactly one of target, view, or query"),
    };
  }
  let url: string;
  let message: string;
  let item: ItemOutput | undefined;
  if (nonEmpty(input.view)) {
    url = showUrl(listIds[input.view]);
    message = input.view;
  } else if (nonEmpty(input.query)) {
    url = searchUrl(input.query);
    message = `search: ${input.query}`;
  } else {
    const target = input.target ?? "";
    const resolved = attempt(target, () => resolveOne(context.backend.model, target, "open"));
    if ("error" in resolved) return { success: false, verified: false, error: resolved.error };
    url = showUrl(resolved.value.uuid);
    message = resolved.value.title;
    item = itemOutput(resolved.value, context.backend.model.calendar);
  }
  let opened: boolean;
  try {
    opened = await context.backend.open(url);
  } catch (error) {
    return { success: false, verified: false, error: executionFailed(error) };
  }
  return {
    success: true,
    verified: opened,
    message,
    ...(item === undefined ? {} : { item }),
    url,
    opened,
  };
}

function statusFilter(status: string): Status | undefined {
  return isStatus(status) ? status : undefined;
}

function tagged<T extends { readonly tags: readonly string[] }>(
  items: readonly T[],
  tag: string,
): T[] {
  return items.filter((item) => item.tags.some((title) => equalFold(title, tag)));
}

function nonEmpty(value: string | undefined): value is string {
  return value !== undefined && value !== "";
}

function attempt<T>(query: string, run: () => T): { value: T } | { error: ToolError } {
  try {
    return { value: run() };
  } catch (error) {
    return { error: resolutionError(query, error) };
  }
}

/** The result of a list that failed: the error, and an empty first page. */
export function pageError<T>(error: ToolError): PageResult<T> {
  return { success: false, error, items: [], total: 0, page: 1, pages: 1 };
}

function pageOf<T>(
  all: readonly T[],
  input: PageInput,
  limits: PageLimits,
  shape: (items: readonly T[]) => readonly T[] = (items) => items,
): PageResult<T> {
  const requested = input.limit ?? 0;
  const limit =
    requested <= 0 ? limits.defaultLimit : Math.min(Math.trunc(requested), limits.maxLimit);
  const page = Math.max(Math.trunc(input.page ?? 1), 1);
  const total = all.length;
  const pages = Math.max(Math.ceil(total / limit), 1);
  const items = page > pages ? [] : all.slice((page - 1) * limit, page * limit);
  return { success: true, items: shape(items), total, page, pages };
}
