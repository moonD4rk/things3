import type { Destination, Edit, NewProject, NewTodo, Schedule } from "./change/change.ts";
import type { CommitBody } from "./cloud/wire.ts";
import type { Item, Status } from "./readmodel/model.ts";
import type { ReadModel } from "./readmodel/store.ts";

/** Tells where a backend reads and writes: the Mac app's database, or Things Cloud. */
export type BackendKind = "local" | "cloud";

/** What the tools run against: a read model, a step that makes it current, and a way to open links. */
export interface Backend {
  readonly kind: BackendKind;
  readonly model: ReadModel;
  /** Makes the database current before a read: nothing locally, an incremental sync in the cloud. */
  prepare(): Promise<void>;
  /** Follows a things:/// URL on this machine and reports whether it did; the cloud has no app to open. */
  open(url: string): Promise<boolean>;
  /** Carries out the write tools; a backend without one serves only reads and open. */
  readonly writer?: Writer;
}

/**
 * How far a writer carries a change: preview renders it without sending it, send sends it without
 * reading it back, and verify, the default, sends it and confirms it.
 */
export type WriteMode = "preview" | "send" | "verify";

/** What a backend reports once it has carried out a change. */
export interface WriteOutcome {
  /** True once the change is seen in the database, or when nothing needed to change. */
  readonly verified: boolean;
  /** The item as it stands after a confirmed write. */
  readonly item?: Item;
  readonly message?: string;
  /** The things:/// link a preview of the local backend would send. */
  readonly url?: string;
  /** The commit a preview of the cloud backend would send. */
  readonly commit?: CommitBody;
}

/** The message of a write that was sent but, as asked, not read back. */
export const skippedMessage = "verification skipped";

/**
 * Carries out the changes of the write tools, each backend in its own way. Targets arrive resolved and
 * writable; a change the backend cannot express throws InputError before anything is sent.
 */
export interface Writer {
  addTodo(todo: NewTodo): Promise<WriteOutcome>;
  addProject(project: NewProject): Promise<WriteOutcome>;
  complete(target: Item, status: Status): Promise<WriteOutcome>;
  schedule(target: Item, schedule: Schedule): Promise<WriteOutcome>;
  move(target: Item, destination: Destination): Promise<WriteOutcome>;
  edit(target: Item, edit: Edit): Promise<WriteOutcome>;
}

/** Thrown when the backend refuses a write for a reason that retrying does not fix; `hint` says what does. */
export class WriteRefusedError extends Error {
  override name = "WriteRefusedError";
  readonly hint: string;

  constructor(message: string, hint: string) {
    super(message);
    this.hint = hint;
  }
}

/** The message of a write that was not sent because the item already is as asked. */
export const unchangedMessage =
  "nothing to change: the item is already as requested, so nothing was sent";
