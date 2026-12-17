import type { Destination, Edit, NewProject, NewTodo, Schedule, Status } from "./change/change.ts";
import type { CommitBody } from "./cloud/wire.ts";
import type { Item } from "./readmodel/model.ts";
import type { ReadModel } from "./readmodel/store.ts";

/** BackendKind tells where a backend reads and writes: the Mac app's database, or Things Cloud. */
export type BackendKind = "local" | "cloud";

/** Backend is what the tools run against: a read model, a step that makes it current, and a way to open links. */
export interface Backend {
  readonly kind: BackendKind;
  readonly model: ReadModel;
  /** prepare makes the database current before a read: nothing locally, an incremental sync in the cloud. */
  prepare(): Promise<void>;
  /** open follows a things:/// URL on this machine and reports whether it did; the cloud has no app to open. */
  open(url: string): Promise<boolean>;
  /** writer carries out the write tools; a backend without one serves only reads and open. */
  readonly writer?: Writer;
}

/**
 * WriteMode says how far a writer carries a change: preview renders it without sending it, send sends it without
 * reading it back, and verify, the default, sends it and confirms it.
 */
export type WriteMode = "preview" | "send" | "verify";

/** WriteOutcome is what a backend reports once it has carried out a change. */
export interface WriteOutcome {
  /** verified is true once the change is seen in the database, or when nothing needed to change. */
  readonly verified: boolean;
  /** item is the item as it stands after a confirmed write. */
  readonly item?: Item;
  readonly message?: string;
  /** url is the things:/// link a preview of the local backend would send. */
  readonly url?: string;
  /** commit is the commit a preview of the cloud backend would send. */
  readonly commit?: CommitBody;
}

/** skippedMessage is the message of a write that was sent but, as asked, not read back. */
export const skippedMessage = "verification skipped";

/**
 * Writer carries out the changes of the write tools, each backend in its own way. Targets arrive resolved and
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

/** WriteRefusedError is a write the backend refuses for a reason that retrying does not fix; hint says what does. */
export class WriteRefusedError extends Error {
  readonly hint: string;

  constructor(message: string, hint: string) {
    super(message);
    this.hint = hint;
  }
}

/** unchangedMessage is the message of a write that was not sent because the item already is as asked. */
export const unchangedMessage =
  "nothing to change: the item is already as requested, so nothing was sent";
