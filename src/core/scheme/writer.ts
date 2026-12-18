import type { WriteMode, WriteOutcome, Writer } from "../backend.ts";
import {
  editUnchanged,
  moveUnchanged,
  scheduleUnchanged,
  statusUnchanged,
} from "../change/change.ts";
import type { Destination, Edit, NewProject, NewTodo, Schedule } from "../change/change.ts";
import type { Item, Status } from "../readmodel/model.ts";
import type { ReadModel } from "../readmodel/store.ts";
import { textColumn } from "../sql.ts";
import type { SqlDatabase } from "../sql.ts";
import { confirmAdded, confirmModified, confirmStatus } from "./confirm.ts";
import type { Confirmation, ConfirmOptions } from "./confirm.ts";
import { addProjectUrl, addTodoUrl, completeUrl, editUrl, moveUrl, scheduleUrl } from "./write.ts";
import { MissingTokenError } from "./write.ts";
import type { AuthToken } from "./write.ts";

/** What writing through the URL scheme needs. */
export interface SchemeWriterOptions {
  readonly model: ReadModel;
  readonly token: AuthToken;
  /** Hands a things:/// URL to the app, in the background. */
  readonly run: (url: string) => Promise<void>;
  readonly confirm: ConfirmOptions;
  readonly mode?: WriteMode;
}

// Creation dates are compared with a margin, so a clock step between this process and the app cannot hide one.
const guardBand = 2;

/** Writes through the Things URL scheme and confirms each write against the app's database. */
export class SchemeWriter implements Writer {
  readonly #options: SchemeWriterOptions;
  #last: Promise<unknown> = Promise.resolve();

  constructor(options: SchemeWriterOptions) {
    this.#options = options;
  }

  async addTodo(todo: NewTodo): Promise<WriteOutcome> {
    const { model, confirm } = this.#options;
    const url = addTodoUrl(todo);
    const since = model.now() - guardBand;
    return this.#send(url, () => confirmAdded(model, "todo", todo.title, since, confirm));
  }

  async addProject(project: NewProject): Promise<WriteOutcome> {
    const { model, confirm } = this.#options;
    const url = addProjectUrl(project);
    const since = model.now() - guardBand;
    return this.#send(url, () => confirmAdded(model, "project", project.title, since, confirm));
  }

  async complete(target: Item, status: Status): Promise<WriteOutcome> {
    const { model, confirm, token } = this.#options;
    const url = completeUrl(target, status, token);
    if (this.#previewing()) return { status: "preview", url };
    if (statusUnchanged(target, status)) return unchanged(target);
    return this.#send(url, () => confirmStatus(model, target, status, confirm));
  }

  async schedule(target: Item, schedule: Schedule): Promise<WriteOutcome> {
    const { model, token } = this.#options;
    const url = scheduleUrl(target, schedule, token);
    if (this.#previewing()) return { status: "preview", url };
    if (scheduleUnchanged(target, schedule, model.today())) return unchanged(target);
    return this.#modify(url, target);
  }

  async move(target: Item, destination: Destination): Promise<WriteOutcome> {
    const url = moveUrl(target, destination, this.#options.token);
    if (this.#previewing()) return { status: "preview", url };
    if (moveUnchanged(target, destination)) return unchanged(target);
    return this.#modify(url, target);
  }

  async edit(target: Item, edit: Edit): Promise<WriteOutcome> {
    const url = editUrl(target, edit, this.#options.token);
    if (this.#previewing()) return { status: "preview", url };
    if (editUnchanged(target, edit)) return unchanged(target);
    return this.#modify(url, target);
  }

  #previewing(): boolean {
    return this.#options.mode === "preview";
  }

  #modify(url: string, target: Item): Promise<WriteOutcome> {
    const { model, confirm } = this.#options;
    return this.#send(url, () => confirmModified(model, target, confirm));
  }

  // One write at a time, sent and confirmed, so two creates of one title cannot confirm each other.
  #send(url: string, confirm: () => Promise<Confirmation>): Promise<WriteOutcome> {
    const { mode, run } = this.#options;
    if (mode === "preview") return Promise.resolve({ status: "preview", url });
    const step = this.#last.then(async (): Promise<WriteOutcome> => {
      await run(url);
      return mode === "send" ? { status: "sent" } : outcome(await confirm());
    });
    this.#last = step.catch(() => undefined);
    return step;
  }
}

/** Reads the URL-scheme token from the app's settings; it throws when the app has none. */
export function readAuthToken(db: SqlDatabase): string {
  const [row] = db.exec(
    "SELECT uriSchemeAuthenticationToken AS token FROM TMSettings WHERE uuid = ?",
    settingsUuid,
  );
  const token = row === undefined ? null : textColumn(row, "token");
  if (token === null || token === "") throw new MissingTokenError();
  return token;
}

const settingsUuid = "RhAzEf6qDxCD5PmnZVtBZR";

function unchanged(item: Item): WriteOutcome {
  return { status: "unchanged", item };
}

function outcome(confirmation: Confirmation): WriteOutcome {
  if (confirmation.kind === "confirmed") return { status: "verified", item: confirmation.item };
  if (confirmation.kind === "ambiguous") return { status: "ambiguous" };
  return confirmation.error === undefined
    ? { status: "unconfirmed" }
    : { status: "unconfirmed", detail: errorMessage(confirmation.error) };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
