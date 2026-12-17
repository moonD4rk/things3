import { WriteRefusedError } from "../backend.ts";
import type { Backend, BackendKind, WriteOutcome, Writer } from "../backend.ts";
import {
  checkEdit,
  checkWellFormed,
  editIsEmpty,
  InputError,
  parseDate,
  parseTimeOfDay,
  parseWhen,
} from "../change/change.ts";
import type { Destination, Edit, Status } from "../change/change.ts";
import type { Item } from "../readmodel/model.ts";
import type { ReadModel } from "../readmodel/store.ts";
import {
  AmbiguousError,
  equalFold,
  NotFoundError,
  ReadOnlyError,
  resolveArea,
  resolveHeading,
  resolveProject,
  resolveTarget,
} from "../resolve/resolve.ts";
import { itemOutput } from "./convert.ts";
import { executionFailed, invalidInput, localFailureHint, resolutionError } from "./result.ts";
import type { ToolError, WriteResult } from "./result.ts";
import type { ToolContext } from "./handlers.ts";

/** AddTodoInput is the input of add_todo. */
export interface AddTodoInput {
  readonly title: string;
  readonly notes?: string | undefined;
  readonly when?: string | undefined;
  readonly deadline?: string | undefined;
  readonly reminder?: string | undefined;
  readonly tags?: readonly string[] | null | undefined;
  readonly checklist?: readonly string[] | null | undefined;
  readonly project?: string | undefined;
  readonly area?: string | undefined;
  readonly heading?: string | undefined;
}

/** AddProjectInput is the input of add_project. */
export interface AddProjectInput {
  readonly title: string;
  readonly notes?: string | undefined;
  readonly when?: string | undefined;
  readonly deadline?: string | undefined;
  readonly reminder?: string | undefined;
  readonly tags?: readonly string[] | null | undefined;
  readonly area?: string | undefined;
  readonly todos?: readonly string[] | null | undefined;
}

/** CompleteInput is the input of complete. */
export interface CompleteInput {
  readonly target: string;
  readonly status: Status;
}

/** ScheduleInput is the input of schedule. */
export interface ScheduleInput {
  readonly target: string;
  readonly when: string;
  readonly reminder?: string | undefined;
}

/** MoveInput is the input of move. */
export interface MoveInput {
  readonly target: string;
  readonly to: string;
}

/** EditInput is the input of edit. */
export interface EditInput {
  readonly target: string;
  readonly title?: string | undefined;
  readonly notes?: string | undefined;
  readonly prepend_notes?: string | undefined;
  readonly append_notes?: string | undefined;
  readonly clear_notes?: boolean | undefined;
  readonly deadline?: string | undefined;
  readonly clear_deadline?: boolean | undefined;
  readonly reminder?: string | undefined;
  readonly tags?: readonly string[] | null | undefined;
  readonly add_tags?: readonly string[] | null | undefined;
  readonly clear_tags?: boolean | undefined;
  readonly checklist?: readonly string[] | null | undefined;
  readonly prepend_checklist?: readonly string[] | null | undefined;
  readonly append_checklist?: readonly string[] | null | undefined;
  readonly clear_checklist?: boolean | undefined;
}

/** WriteAction is one write tool's work on a backend: read the input, resolve it, and hand the change to the writer. */
export type WriteAction = (writer: Writer, backend: Backend) => Promise<WriteOutcome>;

const cloudFailureHint = "the change did not reach Things Cloud; retry shortly";
const whenKeywords = new Set(["today", "tomorrow", "evening", "anytime", "someday"]);

/** addTodoAction creates a to-do, placed in a project, under one of its headings, or in an area. */
export function addTodoAction(input: AddTodoInput): WriteAction {
  return (writer, backend) => {
    const { model } = backend;
    checkWellFormed(input);
    if (nonEmpty(input.project) && nonEmpty(input.area)) {
      throw new InputError("project and area are mutually exclusive");
    }
    const notes = nonEmpty(input.notes) ? input.notes : undefined;
    const when = nonEmpty(input.when) ? parseWhen(input.when, model.today()) : undefined;
    const deadline = nonEmpty(input.deadline) ? parseDate("deadline", input.deadline) : undefined;
    const reminder = nonEmpty(input.reminder) ? parseTimeOfDay(input.reminder) : undefined;
    return writer.addTodo({
      title: input.title,
      notes,
      when,
      deadline,
      reminder,
      tags: listed(input.tags),
      checklist: listed(input.checklist),
      ...placeTodo(model, input),
    });
  };
}

/** addTodo is the add_todo tool. */
export function addTodo(context: ToolContext, input: AddTodoInput): Promise<WriteResult> {
  return writing(context, addTodoAction(input));
}

/** addProjectAction creates a project, optionally in an area and with initial to-dos. */
export function addProjectAction(input: AddProjectInput): WriteAction {
  return (writer, backend) => {
    const { model } = backend;
    checkWellFormed(input);
    const notes = nonEmpty(input.notes) ? input.notes : undefined;
    const when = nonEmpty(input.when) ? parseWhen(input.when, model.today()) : undefined;
    const deadline = nonEmpty(input.deadline) ? parseDate("deadline", input.deadline) : undefined;
    const reminder = nonEmpty(input.reminder) ? parseTimeOfDay(input.reminder) : undefined;
    const tags = listed(input.tags);
    const areaId = nonEmpty(input.area) ? resolveArea(model, input.area).uuid : undefined;
    return writer.addProject({
      title: input.title,
      notes,
      when,
      deadline,
      reminder,
      tags,
      areaId,
      todos: listed(input.todos),
    });
  };
}

/** addProject is the add_project tool. */
export function addProject(context: ToolContext, input: AddProjectInput): Promise<WriteResult> {
  return writing(context, addProjectAction(input));
}

/** completeAction completes, cancels, or reopens a to-do or project; reopening prefers the closed item of a title. */
export function completeAction(input: CompleteInput): WriteAction {
  return (writer, backend) => {
    const { model } = backend;
    checkWellFormed(input);
    const prefer = input.status === "incomplete" ? "closed" : "open";
    return writer.complete(resolveTarget(model, input.target, prefer), input.status);
  };
}

/** complete is the complete tool. */
export function complete(context: ToolContext, input: CompleteInput): Promise<WriteResult> {
  return writing(context, completeAction(input));
}

/** scheduleAction sets when a to-do or project is scheduled, optionally with a reminder on that day. */
export function scheduleAction(input: ScheduleInput): WriteAction {
  return (writer, backend) => {
    const { model } = backend;
    checkWellFormed(input);
    const reminder = nonEmpty(input.reminder) ? parseTimeOfDay(input.reminder) : undefined;
    const target = resolveTarget(model, input.target, "open");
    return writer.schedule(target, { when: parseWhen(input.when, model.today()), reminder });
  };
}

/** schedule is the schedule tool. */
export function schedule(context: ToolContext, input: ScheduleInput): Promise<WriteResult> {
  return writing(context, scheduleAction(input));
}

/** moveAction moves a to-do into a project or area, or a project into an area. */
export function moveAction(input: MoveInput): WriteAction {
  return (writer, backend) => {
    const { model } = backend;
    checkWellFormed(input);
    if (equalFold(input.to, "inbox")) {
      throw new InputError(
        backend.kind === "local"
          ? "the Things URL scheme cannot move items to the Inbox"
          : "moving items to the Inbox is not supported",
      );
    }
    if (whenKeywords.has(input.to.toLowerCase())) {
      throw new InputError('"to" takes a project or area; use schedule for dates');
    }
    const target = resolveTarget(model, input.target, "open");
    return writer.move(target, destinationOf(model, target, input.to));
  };
}

/** move is the move tool. */
export function move(context: ToolContext, input: MoveInput): Promise<WriteResult> {
  return writing(context, moveAction(input));
}

/** editAction changes a to-do's or project's attributes. */
export function editAction(input: EditInput): WriteAction {
  return (writer, backend) => {
    const { model } = backend;
    checkWellFormed(input);
    const change: Edit = {
      title: nonEmpty(input.title) ? input.title : undefined,
      notes: nonEmpty(input.notes) ? input.notes : undefined,
      clearNotes: input.clear_notes,
      prependNotes: input.prepend_notes,
      appendNotes: input.append_notes,
      deadline: nonEmpty(input.deadline) ? parseDate("deadline", input.deadline) : undefined,
      clearDeadline: input.clear_deadline,
      reminder: nonEmpty(input.reminder) ? parseTimeOfDay(input.reminder) : undefined,
      tags: input.tags ?? undefined,
      clearTags: input.clear_tags,
      addTags: input.add_tags ?? undefined,
      checklist: input.checklist ?? undefined,
      clearChecklist: input.clear_checklist,
      prependChecklist: input.prepend_checklist ?? undefined,
      appendChecklist: input.append_checklist ?? undefined,
    };
    if (editIsEmpty(change)) throw new InputError("nothing to edit; set at least one attribute");
    const target = resolveTarget(model, input.target, "open");
    checkEdit(change, target);
    return writer.edit(target, change);
  };
}

/** edit is the edit tool. */
export function edit(context: ToolContext, input: EditInput): Promise<WriteResult> {
  return writing(context, editAction(input));
}

function placeTodo(
  model: ReadModel,
  input: AddTodoInput,
): { readonly list?: Destination; readonly headingId?: string } {
  if (nonEmpty(input.heading)) {
    if (!nonEmpty(input.project)) throw new InputError("heading requires project");
    const project = resolveProject(model, input.project);
    const heading = resolveHeading(model, project.uuid, input.heading);
    return { list: { kind: "project", uuid: project.uuid }, headingId: heading.uuid };
  }
  if (nonEmpty(input.project)) {
    return { list: { kind: "project", uuid: resolveProject(model, input.project).uuid } };
  }
  if (nonEmpty(input.area)) {
    return { list: { kind: "area", uuid: resolveArea(model, input.area).uuid } };
  }
  return {};
}

// A to-do moves into a project before an area of the same name; a project moves only into an area.
function destinationOf(model: ReadModel, target: Item, query: string): Destination {
  if (target.type === "project") {
    try {
      return { kind: "area", uuid: resolveArea(model, query).uuid };
    } catch (error) {
      if (error instanceof NotFoundError && namesProject(model, query)) {
        throw new InputError("a project can only move to an area, not another project");
      }
      throw error;
    }
  }
  try {
    return { kind: "project", uuid: resolveProject(model, query).uuid };
  } catch (error) {
    if (!(error instanceof NotFoundError)) throw error;
  }
  return { kind: "area", uuid: resolveArea(model, query).uuid };
}

function namesProject(model: ReadModel, query: string): boolean {
  try {
    resolveProject(model, query);
    return true;
  } catch {
    return false;
  }
}

async function writing(context: ToolContext, run: WriteAction): Promise<WriteResult> {
  const { writer, model, kind } = context.backend;
  if (writer === undefined) return failed(invalidInput("this server is read-only"));
  let outcome: WriteOutcome;
  try {
    outcome = await run(writer, context.backend);
  } catch (error) {
    return failed(writeError(error, kind));
  }
  return {
    success: true,
    verified: outcome.verified,
    ...(outcome.message === undefined ? {} : { message: outcome.message }),
    ...(outcome.item === undefined ? {} : { item: itemOutput(outcome.item, model.calendar) }),
  };
}

function writeError(error: unknown, kind: BackendKind): ToolError {
  if (error instanceof InputError || error instanceof ReadOnlyError) {
    return invalidInput(error.message);
  }
  if (error instanceof NotFoundError || error instanceof AmbiguousError) {
    return resolutionError(error.query, error);
  }
  if (error instanceof WriteRefusedError) return executionFailed(error, error.hint);
  return executionFailed(error, kind === "local" ? localFailureHint : cloudFailureHint);
}

function failed(error: ToolError): WriteResult {
  return { success: false, verified: false, error };
}

function listed(values: readonly string[] | null | undefined): readonly string[] | undefined {
  return values === null || values === undefined || values.length === 0 ? undefined : values;
}

function nonEmpty(value: string | undefined): value is string {
  return value !== undefined && value !== "";
}
