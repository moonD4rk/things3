import type { WriteMode, WriteOutcome, Writer } from "../backend.ts";
import { skippedMessage, unchangedMessage, WriteRefusedError } from "../backend.ts";
import {
  editUnchanged,
  moveUnchanged,
  scheduleUnchanged,
  statusUnchanged,
} from "../change/change.ts";
import type { Destination, Edit, NewProject, NewTodo, Schedule, Status } from "../change/change.ts";
import type { Clock } from "../clock.ts";
import { CloudAuthError, CloudConflictError, CloudHttpError } from "../cloud/errors.ts";
import { isCanonicalIdentifier, newIdentifier } from "../cloud/identifier.ts";
import { Operation } from "../cloud/wire.ts";
import type { CommitBody } from "../cloud/wire.ts";
import { silentLogger } from "../logger.ts";
import type { Logger } from "../logger.ts";
import { goQuote } from "../quote.ts";
import type { TaskFilter } from "../readmodel/filter.ts";
import type { Item } from "../readmodel/model.ts";
import type { ReadModel } from "../readmodel/store.ts";
import { checkWritable, NotFoundError, ReadOnlyError } from "../resolve/resolve.ts";
import type { SqlDatabase } from "../sql.ts";
import { readSyncState } from "../sync/store.ts";
import type { SyncState } from "../sync/store.ts";
import { differences, prune } from "./compare.ts";
import type { Difference } from "./compare.ts";
import { ReplicaFacts } from "./facts.ts";
import {
  renderAddProject,
  renderAddTodo,
  renderComplete,
  renderEdit,
  renderMove,
  renderSchedule,
} from "./render.ts";
import type { Plan, RenderContext } from "./render.ts";
import { validatedWrites, wireInstant } from "./shapes.ts";

/** CommitClient posts commits; ThingsCloudClient is one. */
export interface CommitClient {
  commit(historyKey: string, ancestorIndex: number, body: CommitBody): Promise<number>;
}

/** CloudWriterOptions are what writing to Things Cloud needs. */
export interface CloudWriterOptions {
  readonly db: SqlDatabase;
  readonly model: ReadModel;
  readonly client: CommitClient;
  /** sync brings the replica to the head of the history; the backend's single-flight sync. */
  readonly sync: () => Promise<unknown>;
  readonly clock: Clock;
  readonly newIdentifier?: () => string;
  readonly logger?: Logger;
  readonly mode?: WriteMode;
}

type Render = (context: RenderContext, item: Item | undefined) => Plan | undefined;

/**
 * CloudWriter writes by committing to the account's Things Cloud history, one write at a time. Each write is
 * rendered against the replica as it stands when the write's turn comes, committed on top of the head the replica
 * has seen, and verified by syncing the commit back and comparing every property it set.
 */
export class CloudWriter implements Writer {
  readonly #options: CloudWriterOptions;
  readonly #facts: ReplicaFacts;
  #last: Promise<unknown> = Promise.resolve();

  constructor(options: CloudWriterOptions) {
    this.#options = options;
    this.#facts = new ReplicaFacts(options.db);
  }

  addTodo(todo: NewTodo): Promise<WriteOutcome> {
    return this.#serially(undefined, (context) => renderAddTodo(context, todo));
  }

  addProject(project: NewProject): Promise<WriteOutcome> {
    return this.#serially(undefined, (context) => renderAddProject(context, project));
  }

  complete(target: Item, status: Status): Promise<WriteOutcome> {
    return this.#serially(target, (context, item) =>
      item === undefined || statusUnchanged(item, status)
        ? undefined
        : renderComplete(context, item, status),
    );
  }

  schedule(target: Item, schedule: Schedule): Promise<WriteOutcome> {
    return this.#serially(target, (context, item) => {
      if (item === undefined) return undefined;
      const plan = renderSchedule(context, item, schedule);
      return scheduleUnchanged(item, schedule, context.today) ? undefined : plan;
    });
  }

  move(target: Item, destination: Destination): Promise<WriteOutcome> {
    return this.#serially(target, (context, item) =>
      item === undefined || moveUnchanged(item, destination)
        ? undefined
        : renderMove(context, item, destination),
    );
  }

  edit(target: Item, edit: Edit): Promise<WriteOutcome> {
    return this.#serially(target, (context, item) => {
      if (item === undefined) return undefined;
      const plan = renderEdit(context, item, edit);
      return editUnchanged(item, edit) ? undefined : plan;
    });
  }

  // One write at a time: the next one renders against a replica that already holds this one.
  #serially(target: Item | undefined, render: Render): Promise<WriteOutcome> {
    const step = this.#last.then(() => this.#write(target, render));
    this.#last = step.catch(() => undefined);
    return step;
  }

  async #write(target: Item | undefined, render: Render): Promise<WriteOutcome> {
    const { db, client } = this.#options;
    for (let attempt = 1; ; attempt += 1) {
      const state = await this.#current();
      const item = target === undefined ? undefined : this.#writable(target);
      const rendered = render(this.#context(), item);
      const body = rendered === undefined ? undefined : prune(db, rendered.body);
      if (rendered === undefined || body === undefined) {
        return {
          verified: true,
          ...(item === undefined ? {} : { item }),
          message: unchangedMessage,
        };
      }
      const plan: Plan = { ...rendered, body };
      this.#facts.checkReferences(plan.body);
      checkIdentifiers(plan.body);
      if (this.#options.mode === "preview") return { verified: false, commit: plan.body };
      try {
        await client.commit(state.historyKey, state.nextIndex, plan.body);
      } catch (error) {
        if (error instanceof CloudConflictError && attempt === 1) {
          await this.#options.sync();
          continue;
        }
        if (error instanceof CloudConflictError) {
          throw new Error(
            "things3: Things Cloud refused the change twice because the account kept changing",
            { cause: error },
          );
        }
        // An answer that refuses the commit settles it; a request that ends without one leaves it open.
        if (error instanceof CloudHttpError || error instanceof CloudAuthError) throw error;
        const landed = await this.#landed(plan);
        if (landed === "yes") return this.#outcome(plan);
        throw new WriteRefusedError(
          `things3: the answer to the commit was lost (${messageOf(error)}), and ${
            landed === "no"
              ? "the replica does not show it"
              : "the replica could not be synced to look for it"
          }`,
          "the change may still have been made: look for it with get or a list before trying again",
        );
      }
      if (this.#options.mode === "send") return { verified: false, message: skippedMessage };
      try {
        await this.#options.sync();
      } catch (error) {
        return {
          verified: false,
          message: `committed to Things Cloud, not yet read back: ${messageOf(error)}`,
        };
      }
      return this.#outcome(plan);
    }
  }

  // The replica must hold the whole history before a write: a no-op decided on a replica behind it is wrong.
  async #current(): Promise<SyncState> {
    const { db, sync } = this.#options;
    let state = readSyncState(db);
    if (state !== undefined && behind(state)) {
      await sync();
      state = readSyncState(db);
    }
    if (state?.schemaVersion === undefined || state.schemaVersion === null) {
      throw new Error("things3: the replica has not synced with Things Cloud yet");
    }
    if (state.schemaVersion > validatedWrites.schema) {
      throw new WriteRefusedError(
        `Things Cloud reports history schema ${state.schemaVersion}, newer than schema ${validatedWrites.schema} that writes were validated against`,
        "reads keep working; writes resume once things3 is validated against the new schema",
      );
    }
    if (behind(state)) {
      throw new WriteRefusedError(
        `things3: the replica holds ${state.foldedIndex} of the ${Math.max(state.headIndex, state.nextIndex)} changes in the Things Cloud history`,
        "retry in a moment: every call continues the sync",
      );
    }
    return state;
  }

  // Whether a commit whose answer was lost reached the history. A commit is applied whole, so one created
  // object proves it; a commit of modifies shows only once every property reads back.
  async #landed(plan: Plan): Promise<"yes" | "no" | "unknown"> {
    try {
      await this.#options.sync();
    } catch {
      return "unknown";
    }
    const created = Object.entries(plan.body)
      .filter(([, change]) => change.t === Operation.create)
      .map(([id]) => id);
    if (created.length > 0) return created.some((id) => this.#facts.exists(id)) ? "yes" : "no";
    return differences(this.#options.db, plan.body).length === 0 ? "yes" : "no";
  }

  #outcome(plan: Plan): WriteOutcome {
    const { db, model } = this.#options;
    const found = differences(db, plan.body);
    const item = readItem(model, plan.item);
    const reported = item === undefined ? {} : { item };
    if (found.length === 0) return { verified: true, ...reported };
    (this.#options.logger ?? silentLogger).warn("a commit read back differently", {
      objects: Object.keys(plan.body).length,
      properties: describe(found),
    });
    return {
      verified: false,
      ...reported,
      message: `committed to Things Cloud, but it reads back differently (${describe(found)}); another device may have changed the item at the same moment`,
    };
  }

  #writable(target: Item): Item {
    const item = readItem(this.#options.model, target.uuid);
    if (item === undefined) throw new NotFoundError(target.uuid);
    checkWritable(item);
    if (item.repeating) {
      throw new ReadOnlyError(
        `${goQuote(item.title)} repeats; writes through Things Cloud do not change repeating to-dos yet, so change it in the Things app`,
      );
    }
    const problem = this.#facts.containerProblem(item.uuid);
    if (problem !== undefined) {
      throw new ReadOnlyError(`${goQuote(item.title)} ${problem}; change it in the Things app`);
    }
    if (this.#facts.hasIssues(item.uuid)) {
      throw new WriteRefusedError(
        `things3: a sync could not apply every change Things Cloud holds for ${goQuote(item.title)}, so the replica's copy of it may be out of date`,
        "change this item in the Things app; other items can still be written",
      );
    }
    return item;
  }

  #context(): RenderContext {
    const { model, clock } = this.#options;
    return {
      facts: this.#facts,
      now: wireInstant(clock.now()),
      today: model.today(),
      newId: this.#options.newIdentifier ?? (() => newIdentifier()),
    };
  }
}

/** readItem reads a to-do, with its checklist, or a project by identifier, wherever it is. */
export function readItem(model: ReadModel, uuid: string): Item | undefined {
  const filter: TaskFilter = { uuid, trash: "any", templates: "any", limit: 1 };
  return model.todos(filter, { checklist: true })[0] ?? model.projects(filter)[0];
}

// A new identifier that is not canonical Base58 poisons a history for every client, so none is ever sent.
function checkIdentifiers(body: CommitBody): void {
  for (const [id, change] of Object.entries(body)) {
    if (change.t === Operation.create && !isCanonicalIdentifier(id)) {
      throw new Error(`things3: refusing to commit the non-canonical identifier ${goQuote(id)}`);
    }
  }
}

function behind(state: SyncState): boolean {
  return state.foldedIndex < state.nextIndex || state.nextIndex < state.headIndex;
}

function describe(found: readonly Difference[]): string {
  return [...new Set(found.map((difference) => difference.property))].join(", ");
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
