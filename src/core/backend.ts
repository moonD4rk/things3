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

/**
 * What a writer did with a change: verified once it is seen in the database, unchanged when the item
 * already was as asked, sent when it was not read back as asked, unconfirmed or ambiguous when it was
 * sent but not seen, differs when it reads back otherwise, and preview when it was only rendered.
 */
export type WriteOutcome =
  | { readonly status: "verified" | "unchanged"; readonly item: Item | undefined }
  | { readonly status: "sent" | "ambiguous" }
  | { readonly status: "unconfirmed"; readonly detail?: string }
  | { readonly status: "differs"; readonly item: Item | undefined; readonly detail: string }
  | { readonly status: "preview"; readonly url?: string; readonly commit?: CommitBody };

/** Whether an outcome leaves the item as asked: seen in the database, or already as it was. */
export function isVerified(outcome: WriteOutcome): boolean {
  return outcome.status === "verified" || outcome.status === "unchanged";
}

/** Returns the item as it stands after a write, when the writer read it back. */
export function outcomeItem(outcome: WriteOutcome): Item | undefined {
  return "item" in outcome ? outcome.item : undefined;
}

/** Words an outcome for the tools and the command line; a plain verified write or a preview needs none. */
export function outcomeMessage(outcome: WriteOutcome, kind: BackendKind): string | undefined {
  switch (outcome.status) {
    case "verified":
    case "preview":
      return undefined;
    case "unchanged":
      return "nothing to change: the item is already as requested, so nothing was sent";
    case "sent":
      return "verification skipped";
    case "ambiguous":
      return "sent to Things; several same-title items exist, cannot identify the created one";
    case "unconfirmed": {
      const caveat =
        kind === "local"
          ? "sent to Things, not yet confirmed"
          : "committed to Things Cloud, not yet read back";
      return outcome.detail === undefined ? caveat : `${caveat}: ${outcome.detail}`;
    }
    case "differs":
      return `committed to Things Cloud, but it reads back differently (${outcome.detail}); another device may have changed the item at the same moment`;
    default:
      return outcome satisfies never;
  }
}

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

  constructor(message: string, hint: string, options?: ErrorOptions) {
    super(message, options);
    this.hint = hint;
  }
}
