import { fromJsonSchema, McpServer } from "@modelcontextprotocol/server";
import type { CallToolResult, StandardSchemaWithJSON } from "@modelcontextprotocol/server";
import type { Backend, BackendKind } from "../backend.ts";
import { get, listAreas, listProjects, listTags, listTodos, open, search } from "./handlers.ts";
import { executionFailed, toolError } from "./result.ts";
import type { PageResult, ToolError, WriteResult } from "./result.ts";
import { addProject, addTodo, complete, edit, move, schedule } from "./writes.ts";
import type {
  AddProjectInput,
  AddTodoInput,
  CompleteInput,
  EditInput,
  MoveInput,
  ScheduleInput,
} from "./writes.ts";
import type {
  GetInput,
  ListProjectsInput,
  ListTodosInput,
  OpenInput,
  PageInput,
  SearchInput,
  ToolContext,
} from "./handlers.ts";
import {
  addProjectInput,
  addTodoInput,
  areaPageOutput,
  completeInput,
  editInput,
  getInput,
  getOutput,
  itemPageOutput,
  listProjectsInput,
  listTodosInput,
  moveInput,
  openInput,
  openOutput,
  pageOnlyInput,
  scheduleInput,
  searchInput,
  tagPageOutput,
  writeOutput,
} from "./schemas.ts";
import type { JsonSchema, PageLimits } from "./schemas.ts";

/** Configures a things3 MCP server. */
export interface ServerOptions {
  readonly version: string;
  /** Leaves out every tool that acts: the writes, and open, which acts on the screen locally. */
  readonly readOnly?: boolean;
  /** Lowers the cap on the page size for the session; it never raises it above 100. */
  readonly maxLimit?: number;
}

const syncFailureHint = "reads wait for the replica to catch up with Things Cloud; retry shortly";
const writeFailureHints: Readonly<Record<BackendKind, string>> = {
  local: "write tools require macOS with Things 3 installed and running",
  cloud: "the change did not reach Things Cloud; retry shortly",
};
const defaultLimit = 20;
const maxLimit = 100;

/** Resolves the page sizes of a session; the default never exceeds the cap. */
export function pageLimits(cap?: number): PageLimits {
  const limit = cap !== undefined && cap > 0 ? Math.min(cap, maxLimit) : maxLimit;
  return { defaultLimit: Math.min(defaultLimit, limit), maxLimit: limit };
}

/**
 * Builds the MCP server over a backend: the read tools always, and unless read-only, open and the
 * write tools of a backend that writes.
 */
export function createServer(backend: Backend, options: ServerOptions): McpServer {
  const context: ToolContext = { backend, limits: pageLimits(options.maxLimit) };
  const readOnly = options.readOnly === true;
  const writes = !readOnly && backend.writer !== undefined;
  const server = new McpServer(
    { name: "things3", version: options.version },
    { instructions: instructions(backend.kind, { open: !readOnly, writes }) },
  );
  const tool = <In>(spec: {
    readonly name: string;
    readonly description: string;
    readonly input: StandardSchemaWithJSON<In, In>;
    readonly output: JsonSchema;
    readonly run: (input: In) => object | Promise<object>;
    readonly fail: (error: ToolError) => object;
    readonly hint?: string | undefined;
  }): void => {
    server.registerTool(
      spec.name,
      {
        description: spec.description,
        inputSchema: spec.input,
        outputSchema: fromJsonSchema(spec.output),
      },
      async (args: In): Promise<CallToolResult> => {
        try {
          await backend.prepare();
        } catch (error) {
          return answer(spec.fail(executionFailed(error, syncFailureHint)));
        }
        try {
          return answer(await spec.run(args));
        } catch (error) {
          return answer(spec.fail(toolError(error, spec.hint)));
        }
      },
    );
  };
  const limits = context.limits;
  tool({
    name: "list_todos",
    description: descriptions.listTodos,
    input: fromJsonSchema<ListTodosInput>(listTodosInput(limits)),
    output: itemPageOutput,
    run: (input) => listTodos(context, input),
    fail: pageError,
  });
  tool({
    name: "list_projects",
    description: descriptions.listProjects,
    input: fromJsonSchema<ListProjectsInput>(listProjectsInput(limits)),
    output: itemPageOutput,
    run: (input) => listProjects(context, input),
    fail: pageError,
  });
  tool({
    name: "list_areas",
    description: descriptions.listAreas,
    input: fromJsonSchema<PageInput>(pageOnlyInput(limits)),
    output: areaPageOutput,
    run: (input) => listAreas(context, input),
    fail: pageError,
  });
  tool({
    name: "list_tags",
    description: descriptions.listTags,
    input: fromJsonSchema<PageInput>(pageOnlyInput(limits)),
    output: tagPageOutput,
    run: (input) => listTags(context, input),
    fail: pageError,
  });
  tool({
    name: "search",
    description: descriptions.search,
    input: fromJsonSchema<SearchInput>(searchInput(limits)),
    output: itemPageOutput,
    run: (input) => search(context, input),
    fail: pageError,
  });
  tool({
    name: "get",
    description: descriptions.get,
    input: fromJsonSchema<GetInput>(getInput),
    output: getOutput,
    run: (input) => get(context, input),
    fail: (error) => ({ success: false, error }),
  });
  if (writes) {
    const write = <In>(
      name: string,
      description: string,
      input: StandardSchemaWithJSON<In, In>,
      run: (input: In) => Promise<WriteResult>,
    ): void => {
      tool({
        name,
        description,
        input,
        output: writeOutput(backend.kind),
        run,
        fail: writeFailure,
        hint: writeFailureHints[backend.kind],
      });
    };
    const about = (text: string): string => (backend.kind === "local" ? text : cloudWrite(text));
    write(
      "add_todo",
      about(descriptions.addTodo),
      fromJsonSchema<AddTodoInput>(addTodoInput(backend.kind)),
      (input) => addTodo(context, input),
    );
    write(
      "add_project",
      about(descriptions.addProject),
      fromJsonSchema<AddProjectInput>(addProjectInput(backend.kind)),
      (input) => addProject(context, input),
    );
    write(
      "complete",
      about(descriptions.complete),
      fromJsonSchema<CompleteInput>(completeInput),
      (input) => complete(context, input),
    );
    write(
      "schedule",
      about(descriptions.schedule),
      fromJsonSchema<ScheduleInput>(scheduleInput),
      (input) => schedule(context, input),
    );
    write("move", about(descriptions.move), fromJsonSchema<MoveInput>(moveInput), (input) =>
      move(context, input),
    );
    write("edit", about(descriptions.edit), fromJsonSchema<EditInput>(editInput), (input) =>
      edit(context, input),
    );
  }
  if (!readOnly) {
    tool({
      name: "open",
      description: backend.kind === "local" ? descriptions.openLocal : descriptions.openCloud,
      input: fromJsonSchema<OpenInput>(openInput),
      output: openOutput(backend.kind),
      run: (input) => open(context, input),
      fail: writeFailure,
      hint: backend.kind === "local" ? writeFailureHints.local : undefined,
    });
  }
  return server;
}

// The write descriptions were written for the URL scheme; on the cloud three of their sentences differ.
function cloudWrite(description: string): string {
  return description
    .replace("Unknown tags are ignored by Things.", "Tags must already exist in Things.")
    .replace("The URL scheme cannot move items to the Inbox", "Items cannot move to the Inbox")
    .replace(/verified in the database\.$/u, "verified by reading it back from Things Cloud.");
}

function pageError<T>(error: ToolError): PageResult<T> {
  return { success: false, error, items: [], total: 0, page: 1, pages: 1 };
}

function writeFailure(error: ToolError): WriteResult {
  return { success: false, verified: false, error };
}

function answer(result: object): CallToolResult {
  return {
    content: [{ type: "text", text: JSON.stringify(result) }],
    structuredContent: { ...result },
  };
}

/** Which tools beyond the reads a session offers. */
export interface InstructionOptions {
  readonly open: boolean;
  readonly writes: boolean;
}

/** Frames the tools for a model, stating the limits of the backend it talks to. */
export function instructions(kind: BackendKind, offers: InstructionOptions): string {
  const reads =
    kind === "local"
      ? "Reads (list_todos, list_projects, list_areas, list_tags, search, get) query the local database."
      : "Reads (list_todos, list_projects, list_areas, list_tags, search, get) query a copy of the account that syncs from Things Cloud before every call.";
  const writes = !offers.writes
    ? ""
    : kind === "local"
      ? " Writes (add_todo, add_project, complete, schedule, move, edit) go through the Things URL scheme and are confirmed against the database; each result reports verified true or false. A write that would change nothing is not sent and reports verified true with the item as it stands. A schedule, move, or edit that Things ignores, such as one naming only unknown tags, reports false; complete is confirmed by the status itself."
      : " Writes (add_todo, add_project, complete, schedule, move, edit) are commits to the account's Things Cloud history, which every device then syncs; each is read back from Things Cloud and compared property by property, and the result reports verified true when the item reads back as written. A write that would change nothing is not sent and reports verified true with the item as it stands.";
  const opens = !offers.open
    ? ""
    : kind === "local"
      ? " open reveals an item or list in the Things app."
      : " open returns a things:/// link to an item or list, which opens it in the Things app on any of the user's devices.";
  const limits =
    kind === "local"
      ? "Inherited URL-scheme limits: no delete or trash, no move to Inbox, checklist items can be replaced or added but not checked off or changed one by one, and unknown tags are ignored by Things. Trashed items and repeating series (template true) can be read and opened by UUID but not changed; repeat says how a series recurs."
      : "Limits: no delete or trash, no move to Inbox, checklist items can be replaced or added but not checked off or changed one by one, tags must already exist (an unknown tag is an error), and a project closes only once its todos are closed. Trashed items and repeating todos, series and occurrences alike (repeating true), can be read and opened by UUID but not changed; repeat says how a series recurs.";
  const resolution = offers.writes
    ? `Wherever a tool accepts an id, target, or destination it resolves a full UUID, a UUID prefix of four or more characters, an exact title, or a title substring. When a title names several items the single open one wins (the single closed one when reopening); a match that is still ambiguous returns candidate UUIDs to retry with. A todo reports the project and area it belongs to even when it sits under a heading or inside a project. Dates use YYYY-MM-DD; when also accepts today, tomorrow, evening, anytime, and someday; reminder uses HH:MM. ${limits}`
    : "Wherever a tool accepts an id or target it resolves a full UUID, a UUID prefix of four or more characters, an exact title, or a title substring. When a title names several items the single open one wins; a match that is still ambiguous returns candidate UUIDs to retry with. A todo reports the project and area it belongs to even when it sits under a heading or inside a project. Dates use YYYY-MM-DD. Trashed items and repeating series (template true) can be read and opened by UUID; repeat says how a series recurs.";
  return [
    "things3 exposes the Things 3 task manager as verb-shaped tools that mirror its command line.",
    reads + writes + opens,
    resolution,
    "Lists report total and pages. Start with the default page size, which answers most questions, and fetch further pages only when the question needs them. When only the count matters, pass limit 1 and read total. For a date-scoped question on upcoming, logbook, or deadlines, pass days rather than paging the whole view. List and search items shorten notes; get returns the full note.",
  ].join("\n\n");
}

const descriptions = {
  addTodo:
    "Create a todo. title is required. when accepts today, tomorrow, evening, anytime, someday, or " +
    "YYYY-MM-DD; deadline is YYYY-MM-DD; reminder is HH:MM. Place it with project, area (mutually " +
    "exclusive), or heading (a heading within the destination project, requires project). tags and " +
    "checklist take lists. Unknown tags are ignored by Things. The result reports whether the write was " +
    "verified in the database.",
  addProject:
    "Create a project. title is required. when accepts today, tomorrow, evening, anytime, someday, or " +
    "YYYY-MM-DD; deadline is YYYY-MM-DD; reminder is HH:MM. area places it; tags takes a list; todos seeds " +
    "initial child todos. Unknown tags are ignored by Things. The result reports whether the write was " +
    "verified in the database.",
  complete:
    "Set a todo or project's status. status is required: completed, canceled, or incomplete " +
    "(which reopens a completed or canceled item). target resolves a UUID, prefix, or title. The result " +
    "reports whether the status change was verified in the database.",
  schedule:
    "Schedule a todo or project (the app's When). when is required: today, tomorrow, evening, " +
    "anytime, someday, or YYYY-MM-DD. reminder (HH:MM) optionally sets a reminder on that day; it needs a " +
    "day, so it is rejected with anytime or someday. target resolves a UUID, prefix, or title. The result " +
    "reports whether the change was verified in the database.",
  move:
    "Move a todo or project to a project or area (the app's Move). to is required and resolves a " +
    "UUID, prefix, or title. A todo can move to a project or an area; a project can move only to an area. " +
    "The URL scheme cannot move items to the Inbox, and dates belong to schedule, not here. The result " +
    "reports whether the move was verified in the database.",
  edit:
    "Edit a todo or project's attributes; set at least one. title sets the title. notes replaces " +
    "the notes, prepend_notes and append_notes add to them, clear_notes empties them. deadline " +
    "(YYYY-MM-DD) sets and clear_deadline removes the deadline. tags replaces all tags, add_tags adds, " +
    "clear_tags removes all. For a todo, checklist replaces the checklist, prepend_checklist and " +
    "append_checklist add items, and clear_checklist removes it; existing items cannot be checked off or " +
    "changed one by one. reminder (HH:MM) keeps the day the item is scheduled for and is rejected on an " +
    "item with no scheduled day (use schedule first). A field and its clear_ counterpart are mutually " +
    "exclusive. target resolves a UUID, prefix, or title. The result reports whether the edit was verified " +
    "in the database.",
  listTodos:
    "List a Things sidebar view exactly as the app shows it. 'view' is required: inbox, today, " +
    "upcoming, anytime, someday, logbook, deadlines, or trash. Items are todos and, where the app lists " +
    "them, projects (type tells which): today and upcoming include scheduled projects, someday lists " +
    "Someday projects and standalone Someday todos, logbook lists closed projects and the closed todos not " +
    "folded into one. anytime holds only todos you can act on now, so todos of a Someday project are " +
    "absent. upcoming is in date order and includes each repeating series at its next occurrence and " +
    "unscheduled items at their deadline; logbook is newest-first, deadlines soonest-first. Narrow further " +
    "by project, area, or tag. For a date-scoped question pass days on upcoming, logbook, or deadlines; " +
    "logbook defaults to the last 30 days. Results are paginated: read total and pages and fetch more pages " +
    "only when the question needs them. Notes are shortened here (notes_truncated); use get for full text.",
  listProjects:
    "List projects, optionally filtered by area or tag. status selects incomplete " +
    "(default), completed, canceled, or any. Results are paginated: read total and pages and fetch more " +
    "only when needed. Notes are shortened here (notes_truncated); use get for full text.",
  listAreas:
    "List all areas. Results are paginated: read total and pages and fetch more only when needed.",
  listTags:
    "List all tags. Results are paginated: read total and pages and fetch more only when needed.",
  search:
    "Full-text search across todos and projects. type narrows to todo, project, or any " +
    "(default). status selects incomplete, completed, canceled, or any (default). tag keeps only items " +
    "carrying that tag. Results are paginated: read total and pages and fetch more only when needed. Notes " +
    "are shortened here (notes_truncated); use get for full text.",
  get:
    "Look up a single todo or project by id (Quick Find): a full UUID, a 4+ character prefix, an " +
    "exact title, or a title substring. When a title names several items, the single open one wins. A todo " +
    "answer includes its checklist; a project answer nests its incomplete todos and headings. A UUID also " +
    "finds trashed items and repeating series (trashed or template is then true). This reads only and never " +
    "opens the app; use open to reveal an item.",
  openLocal:
    "Reveal an item or list in the Things app. Provide exactly one of: target (an item to reveal, " +
    "resolved by UUID, prefix, or title), view (a built-in list: inbox, today, upcoming, anytime, someday, " +
    "logbook, deadlines, or projects), or query (text to run the app's full-text search for). This is the " +
    "only tool that touches the app UI.",
  openCloud:
    "Build a things:/// link to an item or list for the user to follow: it opens the Things app on a Mac, " +
    "iPhone, or iPad. Provide exactly one of: target (an item, resolved by UUID, prefix, or title), view (a " +
    "built-in list: inbox, today, upcoming, anytime, someday, logbook, deadlines, or projects), or query " +
    "(text to run the app's full-text search for). Nothing is opened here: url holds the link and opened is " +
    "false.",
};
