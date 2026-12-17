import type { JsonSchemaType } from "@modelcontextprotocol/server";
import type { BackendKind } from "../backend.ts";
import { statuses } from "../change/change.ts";
import { listIds } from "../scheme/url.ts";
import { viewNames } from "../readmodel/views.ts";

/** A JSON Schema document, as the tools advertise their inputs and outputs. */
export type JsonSchema = JsonSchemaType;

/** The page sizes of a session: the default, and the cap a caller may not exceed. */
export interface PageLimits {
  readonly defaultLimit: number;
  readonly maxLimit: number;
}

/** The statuses list_projects and search accept. */
export const statusFilters = ["incomplete", "completed", "canceled", "any"];

/** The item types search accepts. */
export const searchTypes = ["todo", "project", "any"];

function described(schema: JsonSchema, description: string | undefined): JsonSchema {
  return description === undefined ? schema : { ...schema, description };
}

function string(description?: string): JsonSchema {
  return described({ type: "string" }, description);
}

function boolean(description?: string): JsonSchema {
  return described({ type: "boolean" }, description);
}

function integer(description?: string): JsonSchema {
  return described({ type: "integer" }, description);
}

function enumeration(values: readonly string[], description: string): JsonSchema {
  return { type: "string", enum: values, description };
}

function list(items: JsonSchema, description?: string): JsonSchema {
  return described({ type: ["null", "array"], items }, description);
}

function object(
  properties: Readonly<Record<string, JsonSchema>>,
  required: readonly string[],
  nullable = false,
): JsonSchema {
  return {
    type: nullable ? ["null", "object"] : "object",
    additionalProperties: false,
    properties,
    ...(required.length === 0 ? {} : { required }),
  };
}

const ref = object({ uuid: string(), title: string() }, ["uuid", "title"], true);
const statusText = "incomplete, completed, or canceled";

const itemProperties = {
  type: string("todo or project"),
  uuid: string(),
  title: string(),
  status: string(statusText),
  start: string("the start bucket: inbox, anytime, or someday"),
  notes: string(),
  notes_truncated: boolean("true when notes were shortened; use get for full text"),
  project: ref,
  area: ref,
  heading: ref,
  tags: list(string()),
  when: string("the scheduled start date, YYYY-MM-DD"),
  deadline: string("the deadline date, YYYY-MM-DD"),
  reminder: string("the reminder time, HH:MM"),
  checklist: list(
    object({ uuid: string(), title: string(), status: string(statusText) }, [
      "uuid",
      "title",
      "status",
    ]),
  ),
  evening: boolean("true when the todo is in the This Evening section of Today"),
  repeating: boolean("true when the item belongs to a repeating series"),
  repeat: string("how the series repeats, e.g. every 2 weeks on Mon (paused)"),
  template: boolean("the repeating series itself: read-only, when is its next occurrence"),
  trashed: boolean("true when the item is in the Trash, where it is read-only"),
  completed_at: string("when the item was completed or canceled, RFC 3339"),
};
const itemRequired = ["type", "uuid", "title", "status", "start"];
const item = object(itemProperties, itemRequired);

const toolError = object(
  {
    code: string("one of invalid_input, not_found, ambiguous, execution_failed"),
    message: string("human-readable explanation of the failure"),
    hint: string("an optional suggestion for how to retry successfully"),
    candidates: list(
      object(
        {
          uuid: string("the full UUID to retry with"),
          type: string("todo or project"),
          title: string("the item title"),
        },
        ["uuid", "type", "title"],
      ),
      "for an ambiguous target, the matching items to disambiguate between",
    ),
  },
  ["code", "message"],
  true,
);

function page(items: JsonSchema): JsonSchema {
  return object(
    {
      success: boolean(),
      error: toolError,
      items: list(items),
      total: integer("the total number of items before pagination"),
      page: integer("the 1-based page number returned"),
      pages: integer("the total number of pages available"),
    },
    ["success", "items", "total", "page", "pages"],
  );
}

function pageInput(limits: PageLimits): Record<string, JsonSchema> {
  return {
    limit: {
      type: "integer",
      default: limits.defaultLimit,
      maximum: limits.maxLimit,
      description: `page size; defaults to ${limits.defaultLimit}, capped at ${limits.maxLimit}`,
    },
    page: { type: "integer", default: 1, description: "1-based page number" },
  };
}

/** The output of list_todos, list_projects, and search. */
export const itemPageOutput = page(item);

/** The output of list_areas. */
export const areaPageOutput = page(
  object({ uuid: string(), title: string(), tags: list(string()) }, ["uuid", "title"]),
);

/** The output of list_tags. */
export const tagPageOutput = page(
  object({ uuid: string(), title: string(), shortcut: string() }, ["uuid", "title"]),
);

/** The output of get. */
export const getOutput = object(
  {
    success: boolean(),
    error: toolError,
    item: object(itemProperties, itemRequired, true),
    todos: list(item, "a project's incomplete todos"),
    headings: list(
      object({ uuid: string(), title: string() }, ["uuid", "title"]),
      "a project's headings",
    ),
  },
  ["success"],
);

/** The output of every write: whether it succeeded, and whether it was confirmed. */
export function writeOutput(kind: BackendKind): JsonSchema {
  return object(
    {
      success: boolean(),
      error: toolError,
      verified: boolean(
        kind === "local"
          ? "whether the write was confirmed in the database"
          : "whether the write read back from Things Cloud as it was sent",
      ),
      message: string(),
      item: described(
        object(itemProperties, itemRequired, true),
        "the item as it stands after a confirmed write",
      ),
    },
    ["success", "verified"],
  );
}

/** The output of open: the result of a write, with the link and whether it was followed. */
export function openOutput(kind: BackendKind): JsonSchema {
  return object(
    {
      success: boolean(),
      error: toolError,
      verified: boolean(
        kind === "local"
          ? "whether the write was confirmed in the database"
          : "true when the link was opened on this machine",
      ),
      message: string(),
      item: described(
        object(itemProperties, itemRequired, true),
        "the item as it stands after a confirmed write",
      ),
      url: string("the things:/// link to the item, list, or search"),
      opened: boolean("true when the link was opened in the Things app on this machine"),
    },
    ["success", "verified"],
  );
}

/** The input of list_todos. */
export function listTodosInput(limits: PageLimits): JsonSchema {
  return object(
    {
      view: enumeration(viewNames, "the sidebar view to list"),
      project: string("keep only todos in this project (UUID, prefix, or title)"),
      area: string("keep only items in this area (UUID, prefix, or title)"),
      tag: string("keep only items carrying this tag, case-insensitive"),
      days: {
        type: ["null", "integer"],
        description: "day window for upcoming/logbook/deadlines; logbook defaults to 30, 0 = all",
      },
      ...pageInput(limits),
    },
    ["view"],
  );
}

/** The input of list_projects. */
export function listProjectsInput(limits: PageLimits): JsonSchema {
  return object(
    {
      area: string("keep only projects in this area (UUID, prefix, or title)"),
      tag: string("keep only projects carrying this tag, case-insensitive"),
      status: enumeration(statusFilters, "incomplete (default), completed, canceled, or any"),
      ...pageInput(limits),
    },
    [],
  );
}

/** The input of list_areas and list_tags. */
export function pageOnlyInput(limits: PageLimits): JsonSchema {
  return object(pageInput(limits), []);
}

/** The input of search. */
export function searchInput(limits: PageLimits): JsonSchema {
  return object(
    {
      query: string("the text to search for in titles and notes"),
      type: enumeration(searchTypes, "todo, project, or any (default)"),
      status: enumeration(statusFilters, "incomplete, completed, canceled, or any (default)"),
      tag: string("keep only items carrying this tag, case-insensitive"),
      ...pageInput(limits),
    },
    ["query"],
  );
}

/** The input of get. */
export const getInput = object(
  {
    id: string(
      "the item to look up: full UUID, 4+ character prefix, exact title, or title substring",
    ),
  },
  ["id"],
);

/** The input of open. */
export const openInput = object(
  {
    target: string("an item to reveal (UUID, prefix, or title)"),
    view: enumeration(Object.keys(listIds), "a built-in list to open"),
    query: string("text to open the app's search for"),
  },
  [],
);

const whenText = "today, tomorrow, evening, anytime, someday, or YYYY-MM-DD";

function tagsText(kind: BackendKind): string {
  return kind === "local"
    ? "tag names; unknown tags are ignored by Things"
    : "tag names; each must already exist in Things";
}

/** The input of add_todo. */
export function addTodoInput(kind: BackendKind): JsonSchema {
  return object(
    {
      title: string("the todo title"),
      notes: string("the todo notes"),
      when: string(`schedule: ${whenText}`),
      deadline: string("deadline date, YYYY-MM-DD"),
      reminder: string("reminder time, HH:MM"),
      tags: list(string(), tagsText(kind)),
      checklist: list(string(), "checklist item titles"),
      project: string("destination project (UUID, prefix, or title)"),
      area: string("destination area (UUID, prefix, or title); mutually exclusive with project"),
      heading: string("a heading within the destination project; requires project"),
    },
    ["title"],
  );
}

/** The input of add_project. */
export function addProjectInput(kind: BackendKind): JsonSchema {
  return object(
    {
      title: string("the project title"),
      notes: string("the project notes"),
      when: string(`schedule: ${whenText}`),
      deadline: string("deadline date, YYYY-MM-DD"),
      reminder: string("reminder time, HH:MM"),
      tags: list(string(), tagsText(kind)),
      area: string("destination area (UUID, prefix, or title)"),
      todos: list(string(), "initial child todo titles"),
    },
    ["title"],
  );
}

/** The input of complete. */
export const completeInput = object(
  {
    target: string("the item to update (UUID, prefix, or title)"),
    status: enumeration(statuses, "completed, canceled, or incomplete (reopen)"),
  },
  ["target", "status"],
);

/** The input of schedule. */
export const scheduleInput = object(
  {
    target: string("the item to schedule (UUID, prefix, or title)"),
    when: string(whenText),
    reminder: string("reminder time on that day, HH:MM"),
  },
  ["target", "when"],
);

/** The input of move. */
export const moveInput = object(
  {
    target: string("the item to move (UUID, prefix, or title)"),
    to: string("destination project or area (UUID, prefix, or title)"),
  },
  ["target", "to"],
);

/** The input of edit. */
export const editInput = object(
  {
    target: string("the item to edit (UUID, prefix, or title)"),
    title: string("set the title"),
    notes: string("replace the notes"),
    prepend_notes: string("add text before the notes"),
    append_notes: string("add text after the notes"),
    clear_notes: boolean("empty the notes"),
    deadline: string("set the deadline, YYYY-MM-DD"),
    clear_deadline: boolean("clear the deadline"),
    reminder: string("set the reminder HH:MM; requires and keeps a scheduled day"),
    tags: list(string(), "replace all tags"),
    add_tags: list(string(), "add tags without removing existing ones"),
    clear_tags: boolean("remove every tag"),
    checklist: list(string(), "replace the checklist with these items (todos only)"),
    prepend_checklist: list(string(), "add checklist items at the top (todos only)"),
    append_checklist: list(string(), "add checklist items at the bottom (todos only)"),
    clear_checklist: boolean("remove the checklist (todos only)"),
  },
  ["target"],
);
