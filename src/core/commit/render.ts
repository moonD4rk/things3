import {
  characters,
  checklistItemWithNewline,
  InputError,
  maxChecklistItems,
  maxNotesLength,
  maxTitleLength,
  notesTooLong,
  reminderNeedsDate,
  reminderNeedsScheduledDay,
  statusCode,
  titleTooLong,
  titleWithNewline,
  tooManyChecklistItems,
} from "../change/change.ts";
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
import type { CommitBody, WireChange } from "../cloud/wire.ts";
import type { CalendarDay } from "../readmodel/calendar.ts";
import {
  projectType,
  startAnytime,
  startInbox,
  startSomeday,
  todoType,
} from "../readmodel/model.ts";
import type { Item } from "../readmodel/model.ts";
import { goQuote } from "../quote.ts";
import { indexStep } from "./facts.ts";
import type { Place, ReplicaFacts } from "./facts.ts";
import {
  modifyTask,
  newChecklistItem,
  newTask,
  removeChecklistItem,
  todayReference,
  wireDay,
  wireNote,
  wireTime,
} from "./shapes.ts";
import type { TaskPatch } from "./shapes.ts";

/** RenderContext is what rendering a change needs besides the change: the replica, the time, and identifiers. */
export interface RenderContext {
  readonly facts: ReplicaFacts;
  /** now is the wire time of the write, in fractional seconds. */
  readonly now: number;
  readonly today: CalendarDay;
  readonly newId: () => string;
}

/** Plan is one commit ready to send, and the item the tool reports once it has landed. */
export interface Plan {
  readonly body: CommitBody;
  readonly item: string;
}

interface Start {
  readonly start: number;
  readonly startDay: number | null;
  readonly evening: boolean;
}

/** renderAddTodo renders a new to-do, and its checklist, as one commit. */
export function renderAddTodo(context: RenderContext, todo: NewTodo): Plan {
  checkTitle(todo.title);
  if (todo.notes !== undefined) checkNotes(todo.notes);
  if (todo.checklist !== undefined) checkChecklist(todo.checklist, true);
  const when = reminderWhen(todo.when, todo.reminder, context.today);
  const tags = todo.tags === undefined ? [] : context.facts.tagIds(todo.tags);
  const place = placeOf(todo);
  const start =
    when === undefined
      ? { start: place === undefined ? startInbox : startAnytime, startDay: null, evening: false }
      : startOf(when, context.today);
  const body = new CommitBuilder();
  const id = body.add(
    context.newId(),
    newTask({
      type: todoType,
      title: todo.title,
      notes: todo.notes ?? "",
      ...start,
      deadline: dayOrNull(todo.deadline),
      reminder: todo.reminder === undefined ? null : wireTime(todo.reminder),
      heading: place?.kind === "heading" ? place.uuid : undefined,
      project: place?.kind === "project" ? place.uuid : undefined,
      area: place?.kind === "area" ? place.uuid : undefined,
      tags,
      index: context.facts.todoIndex(place ?? { kind: "loose", start: start.start }),
      now: context.now,
    }),
  );
  for (const [position, title] of (todo.checklist ?? []).entries()) {
    body.add(
      context.newId(),
      newChecklistItem({ title, task: id, index: position * indexStep, now: context.now }),
    );
  }
  return { body: body.build(), item: id };
}

/** renderAddProject renders a new project, and its initial to-dos, as one commit. */
export function renderAddProject(context: RenderContext, project: NewProject): Plan {
  checkTitle(project.title);
  if (project.notes !== undefined) checkNotes(project.notes);
  for (const title of project.todos ?? []) checkTitle(title);
  const when = reminderWhen(project.when, project.reminder, context.today);
  const tags = project.tags === undefined ? [] : context.facts.tagIds(project.tags);
  const body = new CommitBuilder();
  const id = body.add(
    context.newId(),
    newTask({
      type: projectType,
      title: project.title,
      notes: project.notes ?? "",
      ...(when === undefined
        ? { start: startAnytime, startDay: null, evening: false }
        : startOf(when, context.today)),
      deadline: dayOrNull(project.deadline),
      reminder: project.reminder === undefined ? null : wireTime(project.reminder),
      area: project.areaId,
      tags,
      index: context.facts.projectIndex(project.areaId),
      now: context.now,
    }),
  );
  for (const [position, title] of (project.todos ?? []).entries()) {
    body.add(
      context.newId(),
      newTask({
        type: todoType,
        title,
        notes: "",
        start: startAnytime,
        startDay: null,
        evening: false,
        deadline: null,
        reminder: null,
        project: id,
        tags: [],
        index: position * indexStep,
        now: context.now,
      }),
    );
  }
  return { body: body.build(), item: id };
}

/**
 * renderComplete renders a status change. A project closes only once its to-dos are closed, as the URL scheme
 * requires; its open headings are archived with it, as the app does.
 */
export function renderComplete(context: RenderContext, item: Item, status: Status): Plan {
  const body = new CommitBuilder();
  const closing = status !== "incomplete";
  const stopped = closing ? context.now : null;
  if (item.type === "project" && closing) {
    if (context.facts.openTodos(item.uuid) > 0) {
      throw new InputError(
        `${goQuote(item.title)} still has open to-dos; complete or cancel them before closing the project`,
      );
    }
    for (const heading of context.facts.openHeadings(item.uuid)) {
      body.add(heading, modifyTask({ ss: statusCode("completed"), sp: stopped }, context.now));
    }
  }
  body.add(item.uuid, modifyTask({ ss: statusCode(status), sp: stopped }, context.now));
  return { body: body.build(), item: item.uuid };
}

/** renderSchedule renders a schedule: the start bucket, day, and evening flag, and the reminder or its absence. */
export function renderSchedule(context: RenderContext, item: Item, schedule: Schedule): Plan {
  const start = startOf(checkReminderDay(schedule.when, schedule.reminder), context.today);
  return modifying(context, item, {
    st: start.start,
    sr: start.startDay,
    tir: todayReference(start.startDay, dayOrNull(item.deadline)),
    sb: start.evening ? 1 : 0,
    ato: schedule.reminder === undefined ? null : wireTime(schedule.reminder),
  });
}

/** renderMove renders a move. A to-do leaves its old place entirely, and one that leaves the Inbox starts Anytime. */
export function renderMove(context: RenderContext, item: Item, destination: Destination): Plan {
  const { facts } = context;
  if (item.type === "project") {
    return modifying(context, item, {
      ar: [destination.uuid],
      ix: facts.projectIndex(destination.uuid),
    });
  }
  const triage = item.start === startInbox ? { st: startAnytime } : {};
  const ix = facts.todoIndex({ kind: destination.kind, uuid: destination.uuid });
  return modifying(
    context,
    item,
    destination.kind === "project"
      ? { pr: [destination.uuid], ar: [], agr: [], ix, ...triage }
      : { ar: [destination.uuid], pr: [], agr: [], ix, ...triage },
  );
}

/**
 * renderEdit renders an edit. Notes go as the whole resulting text; tags as the whole resulting set of
 * identifiers; a checklist replacement deletes the old lines and creates the new ones in the same commit.
 */
export function renderEdit(context: RenderContext, item: Item, edit: Edit): Plan {
  if (edit.title !== undefined) checkTitle(edit.title);
  if (edit.notes !== undefined) checkNotes(edit.notes);
  if (edit.reminder !== undefined && item.startDate === undefined) {
    throw new InputError(reminderNeedsScheduledDay);
  }
  const notes = editedNotes(item.notes, edit);
  const deadlineChanged = edit.clearDeadline === true || edit.deadline !== undefined;
  const deadline = edit.clearDeadline === true ? null : dayOrNull(edit.deadline);
  const tags = editedTags(context.facts, item, edit);
  const patch: TaskPatch = {
    ...(edit.title === undefined ? {} : { tt: edit.title }),
    ...(notes === undefined ? {} : { nt: wireNote(notes) }),
    ...(deadlineChanged
      ? { dd: deadline, tir: todayReference(dayOrNull(item.startDate), deadline) }
      : {}),
    ...(edit.reminder === undefined ? {} : { ato: wireTime(edit.reminder) }),
    ...(tags === undefined ? {} : { tg: tags }),
  };
  const body = new CommitBuilder();
  if (item.type === "todo") editChecklist(context, body, item.uuid, edit);
  if (Object.keys(patch).length > 0) body.add(item.uuid, modifyTask(patch, context.now));
  return { body: body.build(), item: item.uuid };
}

function modifying(context: RenderContext, item: Item, patch: TaskPatch): Plan {
  const body = new CommitBuilder();
  body.add(item.uuid, modifyTask(patch, context.now));
  return { body: body.build(), item: item.uuid };
}

function editedNotes(current: string, edit: Edit): string | undefined {
  const prepend = edit.prependNotes ?? "";
  const append = edit.appendNotes ?? "";
  if (edit.clearNotes !== true && edit.notes === undefined && prepend === "" && append === "") {
    return undefined;
  }
  const base = edit.clearNotes === true ? "" : (edit.notes ?? current);
  return prepend + base + append;
}

function editedTags(facts: ReplicaFacts, item: Item, edit: Edit): string[] | undefined {
  const replace = edit.tags !== undefined && edit.tags.length > 0;
  const add = edit.addTags !== undefined && edit.addTags.length > 0;
  if (!replace && !add && edit.clearTags !== true) return undefined;
  const kept = replace
    ? facts.tagIds(edit.tags ?? [])
    : edit.clearTags === true
      ? []
      : facts.taskTagIds(item.uuid);
  const added = add ? facts.tagIds(edit.addTags ?? []) : [];
  return [...kept, ...added.filter((id) => !kept.includes(id))];
}

function editChecklist(
  context: RenderContext,
  body: CommitBuilder,
  task: string,
  edit: Edit,
): void {
  const replacement = edit.checklist ?? [];
  const prepend = edit.prependChecklist ?? [];
  const append = edit.appendChecklist ?? [];
  checkChecklist(replacement, true);
  checkChecklist(prepend, false);
  checkChecklist(append, false);
  const replacing = replacement.length > 0 || edit.clearChecklist === true;
  if (!replacing && prepend.length === 0 && append.length === 0) return;
  const existing = context.facts.checklist(task);
  if (replacing) for (const line of existing) body.add(line.uuid, removeChecklistItem());
  const kept = replacing ? [] : existing;
  const first = kept[0];
  const last = kept.at(-1);
  const lines =
    first === undefined || last === undefined
      ? [...prepend, ...replacement, ...append].map((title, position) => ({
          title,
          index: position * indexStep,
        }))
      : [
          ...prepend.map((title, position) => ({
            title,
            index: first.index - (prepend.length - position) * indexStep,
          })),
          ...append.map((title, position) => ({
            title,
            index: last.index + (position + 1) * indexStep,
          })),
        ];
  for (const line of lines) {
    body.add(context.newId(), newChecklistItem({ ...line, task, now: context.now }));
  }
}

function placeOf(todo: NewTodo): Place | undefined {
  if (todo.headingId !== undefined) return { kind: "heading", uuid: todo.headingId };
  if (todo.list !== undefined) return { kind: todo.list.kind, uuid: todo.list.uuid };
  return undefined;
}

// A reminder without a when rings today, as the URL scheme's today@HH:MM does.
function reminderWhen(
  when: When | undefined,
  reminder: TimeOfDay | undefined,
  today: CalendarDay,
): When | undefined {
  if (reminder === undefined) return when;
  return checkReminderDay(when ?? { kind: "day", day: today }, reminder);
}

function checkReminderDay(when: When, reminder: TimeOfDay | undefined): When {
  if (reminder !== undefined && (when.kind === "anytime" || when.kind === "someday")) {
    throw new InputError(reminderNeedsDate);
  }
  return when;
}

// A later day waits in Someday until it comes, as the app files it; today or an earlier day is in Today.
function startOf(when: When, today: CalendarDay): Start {
  if (when.kind === "anytime") return { start: startAnytime, startDay: null, evening: false };
  if (when.kind === "someday") return { start: startSomeday, startDay: null, evening: false };
  if (when.kind === "evening") {
    return { start: startAnytime, startDay: wireDay(today), evening: true };
  }
  return {
    start: when.day > today ? startSomeday : startAnytime,
    startDay: wireDay(when.day),
    evening: false,
  };
}

function dayOrNull(day: CalendarDay | undefined): number | null {
  return day === undefined ? null : wireDay(day);
}

function checkTitle(title: string): void {
  if (characters(title) > maxTitleLength) throw new InputError(titleTooLong);
  if (/[\r\n]/u.test(title)) throw new InputError(titleWithNewline);
}

function checkNotes(notes: string): void {
  if (characters(notes) > maxNotesLength) throw new InputError(notesTooLong);
}

function checkChecklist(items: readonly string[], limited: boolean): void {
  if (limited && items.length > maxChecklistItems) throw new InputError(tooManyChecklistItems);
  if (items.some((item) => /[\r\n]/u.test(item))) throw new InputError(checklistItemWithNewline);
}

// A commit body is a map, so a second change to one identifier would silently replace the first.
class CommitBuilder {
  readonly #changes: Record<string, WireChange> = {};

  add(id: string, change: WireChange): string {
    if (Object.hasOwn(this.#changes, id)) {
      throw new Error(`things3: a commit may change ${id} only once`);
    }
    this.#changes[id] = change;
    return id;
  }

  build(): CommitBody {
    return this.#changes;
  }
}
