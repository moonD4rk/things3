import { formatTimeOfDay, InputError } from "../change/change.ts";
import type {
  Destination,
  Edit,
  NewProject,
  NewTodo,
  Schedule,
  Status,
  TimeOfDay,
  When,
} from "../change/change.ts";
import type { Item } from "../readmodel/model.ts";
import { encodeQuery } from "./url.ts";

/** maxTitleLength is the longest title the URL scheme takes, in characters. */
export const maxTitleLength = 4000;
/** maxNotesLength is the longest note the URL scheme takes, in characters. */
export const maxNotesLength = 10_000;
/** maxChecklistItems is the most checklist items one URL may carry. */
export const maxChecklistItems = 100;

/** AuthToken returns the app's URL-scheme token, which every update needs; it throws when the app has none. */
export type AuthToken = () => string;

const titleTooLong = `things3: title exceeds ${maxTitleLength} character limit`;
const notesTooLong = `things3: notes exceed ${maxNotesLength} character limit`;
const tooManyChecklistItems = `things3: checklist exceeds ${maxChecklistItems} item limit`;
const tagWithComma = "things3: tag must not contain a comma";
const checklistItemWithNewline = "things3: checklist item must not contain a newline";
const titleWithNewline = "things3: title must not contain a newline";
const reminderNeedsDate =
  "things3: reminder requires a concrete date, today, tomorrow, or evening (not someday or anytime)";
const reminderNeedsScheduledDay =
  "a reminder needs a scheduled day: schedule the item first, otherwise setting the reminder would move it to today";

type Command = "add" | "add-project" | "update" | "update-project";

// SchemeUrl collects parameters as the Go builders did: a value the scheme cannot carry is remembered, the last
// one wins, and it is reported only when the URL is built, after every lookup of the call has succeeded.
class SchemeUrl {
  readonly #command: Command;
  readonly #id: string | undefined;
  readonly #params: Record<string, string> = {};
  #reminder: TimeOfDay | undefined;
  #error: string | undefined;

  constructor(command: Command, id?: string) {
    this.#command = command;
    this.#id = id;
  }

  set(key: string, value: string): this {
    this.#params[key] = value;
    return this;
  }

  title(value: string): this {
    return this.#limited("title", value, maxTitleLength, titleTooLong);
  }

  notes(value: string): this {
    return this.#limited("notes", value, maxNotesLength, notesTooLong);
  }

  tags(key: string, tags: readonly string[]): this {
    return this.#list(key, tags, ",", tagWithComma);
  }

  checklist(key: string, items: readonly string[], limit?: number): this {
    if (limit !== undefined && items.length > limit) {
      this.#error = tooManyChecklistItems;
      return this;
    }
    return this.#list(key, items, "\n", checklistItemWithNewline);
  }

  todos(titles: readonly string[]): this {
    return this.#list("to-dos", titles, "\n", titleWithNewline);
  }

  when(when: When): this {
    return this.set("when", when.kind === "day" ? when.day : when.kind);
  }

  reminder(time: TimeOfDay): this {
    this.#reminder = time;
    return this;
  }

  build(token?: AuthToken): string {
    if (this.#error !== undefined) throw new InputError(this.#error);
    const params = { ...this.#params };
    if (this.#id !== undefined) {
      const auth = token?.() ?? "";
      if (auth === "") throw new Error("things3: auth token is empty");
      params["id"] = this.#id;
      params["auth-token"] = auth;
    }
    if (this.#reminder !== undefined) {
      const when = params["when"] ?? "today";
      if (when === "someday" || when === "anytime") throw new InputError(reminderNeedsDate);
      params["when"] = `${when}@${formatTimeOfDay(this.#reminder)}`;
    }
    return `things:///${this.#command}?${encodeQuery(params)}`;
  }

  #limited(key: string, value: string, limit: number, tooLong: string): this {
    // Go counted runes, which are code points, not UTF-16 units or graphemes.
    if (Array.from(value).length > limit) {
      this.#error = tooLong;
      return this;
    }
    return this.set(key, value);
  }

  #list(key: string, values: readonly string[], separator: string, invalid: string): this {
    if (values.some((value) => value.includes(separator))) {
      this.#error = invalid;
      return this;
    }
    return this.set(key, values.join(separator));
  }
}

/** addTodoUrl renders a new to-do as a things:///add URL. */
export function addTodoUrl(todo: NewTodo): string {
  const url = new SchemeUrl("add").title(todo.title);
  if (todo.notes !== undefined) url.notes(todo.notes);
  if (todo.when !== undefined) url.when(todo.when);
  if (todo.deadline !== undefined) url.set("deadline", todo.deadline);
  if (todo.reminder !== undefined) url.reminder(todo.reminder);
  if (todo.tags !== undefined) url.tags("tags", todo.tags);
  if (todo.checklist !== undefined) {
    url.checklist("checklist-items", todo.checklist, maxChecklistItems);
  }
  if (todo.listId !== undefined) url.set("list-id", todo.listId);
  if (todo.headingId !== undefined) url.set("heading-id", todo.headingId);
  return url.build();
}

/** addProjectUrl renders a new project as a things:///add-project URL. */
export function addProjectUrl(project: NewProject): string {
  const url = new SchemeUrl("add-project").title(project.title);
  if (project.notes !== undefined) url.notes(project.notes);
  if (project.when !== undefined) url.when(project.when);
  if (project.deadline !== undefined) url.set("deadline", project.deadline);
  if (project.reminder !== undefined) url.reminder(project.reminder);
  if (project.tags !== undefined) url.tags("tags", project.tags);
  if (project.areaId !== undefined) url.set("area-id", project.areaId);
  if (project.todos !== undefined) url.todos(project.todos);
  return url.build();
}

/** completeUrl renders a status change: completed, canceled, or open again. */
export function completeUrl(item: Item, status: Status, token: AuthToken): string {
  const url = update(item);
  if (status === "completed") url.set("completed", "true");
  if (status === "canceled") url.set("canceled", "true");
  if (status === "incomplete") url.set("completed", "false").set("canceled", "false");
  return url.build(token);
}

/** scheduleUrl renders a schedule: a day, This Evening, Anytime, or Someday, and an optional reminder. */
export function scheduleUrl(item: Item, schedule: Schedule, token: AuthToken): string {
  const url = update(item).when(schedule.when);
  if (schedule.reminder !== undefined) url.reminder(schedule.reminder);
  return url.build(token);
}

/** moveUrl renders a move: a to-do into a project or area, a project into an area. */
export function moveUrl(item: Item, destination: Destination, token: AuthToken): string {
  return update(item)
    .set(item.type === "project" ? "area-id" : "list-id", destination.uuid)
    .build(token);
}

/**
 * editUrl renders an edit. A reminder alone would move the item to today, so it re-sends the day the item is
 * scheduled for, which is the one rule that exists only because of the URL scheme.
 */
export function editUrl(item: Item, edit: Edit, token: AuthToken): string {
  const url = update(item);
  if (edit.title !== undefined) url.title(edit.title);
  if (edit.clearNotes === true) url.notes("");
  else if (edit.notes !== undefined) url.notes(edit.notes);
  if (nonEmpty(edit.prependNotes)) url.set("prepend-notes", edit.prependNotes);
  if (nonEmpty(edit.appendNotes)) url.set("append-notes", edit.appendNotes);
  if (edit.clearDeadline === true) url.set("deadline", "");
  else if (edit.deadline !== undefined) url.set("deadline", edit.deadline);
  if (edit.clearTags === true || hasItems(edit.tags)) url.tags("tags", edit.tags ?? []);
  if (hasItems(edit.addTags)) url.tags("add-tags", edit.addTags);
  if (edit.reminder !== undefined) {
    if (item.startDate === undefined) throw new InputError(reminderNeedsScheduledDay);
    const evening = item.type === "todo" && item.evening;
    url.when(evening ? { kind: "evening" } : { kind: "day", day: item.startDate });
    url.reminder(edit.reminder);
  }
  if (item.type === "todo") {
    if (edit.clearChecklist === true || hasItems(edit.checklist)) {
      url.checklist("checklist-items", edit.checklist ?? [], maxChecklistItems);
    }
    if (hasItems(edit.prependChecklist))
      url.checklist("prepend-checklist-items", edit.prependChecklist);
    if (hasItems(edit.appendChecklist))
      url.checklist("append-checklist-items", edit.appendChecklist);
  }
  return url.build(token);
}

function update(item: Item): SchemeUrl {
  return new SchemeUrl(item.type === "project" ? "update-project" : "update", item.uuid);
}

function nonEmpty(value: string | undefined): value is string {
  return value !== undefined && value !== "";
}

function hasItems(values: readonly string[] | undefined): values is readonly string[] {
  return values !== undefined && values.length > 0;
}
