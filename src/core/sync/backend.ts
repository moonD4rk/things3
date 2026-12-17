import type { Backend, WriteMode, Writer } from "../backend.ts";
import type { Clock } from "../clock.ts";
import { CloudWriter } from "../commit/writer.ts";
import type { CommitClient } from "../commit/writer.ts";
import type { Logger } from "../logger.ts";
import type { Calendar } from "../readmodel/calendar.ts";
import { ReadModel } from "../readmodel/store.ts";
import { ensureReplicaSchema } from "../replica/schema.ts";
import type { SqlDatabase } from "../sql.ts";
import { readSyncState } from "./store.ts";

/** CloudBackendOptions configures a CloudBackend. */
export interface CloudBackendOptions {
  readonly db: SqlDatabase;
  readonly clock: Clock;
  readonly calendar: Calendar;
  /** sync advances the replica toward the head of the history; it must not run twice at once. */
  readonly sync: () => Promise<unknown>;
  /** writes commits the write tools' changes; without it the backend serves only reads and open. */
  readonly writes?: CommitClient | undefined;
  /** newIdentifier makes the identifiers of created objects; random canonical ones by default. */
  readonly newIdentifier?: (() => string) | undefined;
  readonly logger?: Logger | undefined;
  /** writeMode says how far the writer carries a change; verify by default. */
  readonly writeMode?: WriteMode | undefined;
}

/** ReplicaNotReadyError says the replica has not been built up to the head of the history yet. */
export class ReplicaNotReadyError extends Error {
  constructor(folded: number, head: number) {
    super(`the replica is still syncing from Things Cloud (${folded} of ${head} changes)`);
  }
}

/** CloudBackend serves the tools from a replica of the account that it syncs before every call. */
export class CloudBackend implements Backend {
  readonly kind = "cloud";
  readonly model: ReadModel;
  readonly writer?: Writer;
  readonly #db: SqlDatabase;
  readonly #sync: () => Promise<unknown>;

  constructor(options: CloudBackendOptions) {
    ensureReplicaSchema(options.db);
    this.#db = options.db;
    this.#sync = options.sync;
    this.model = new ReadModel(options.db, options.clock, options.calendar);
    if (options.writes !== undefined) {
      this.writer = new CloudWriter({
        db: options.db,
        model: this.model,
        client: options.writes,
        sync: options.sync,
        clock: options.clock,
        ...(options.logger === undefined ? {} : { logger: options.logger }),
        ...(options.newIdentifier === undefined ? {} : { newIdentifier: options.newIdentifier }),
        ...(options.writeMode === undefined ? {} : { mode: options.writeMode }),
      });
    }
  }

  /** prepare syncs, then refuses while the first sync, or a refold after a format change, is unfinished. */
  async prepare(): Promise<void> {
    await this.#sync();
    const state = readSyncState(this.#db);
    if (state === undefined) throw new ReplicaNotReadyError(0, 0);
    if (state.syncedAt === null || state.foldedIndex < state.nextIndex) {
      throw new ReplicaNotReadyError(state.foldedIndex, Math.max(state.headIndex, state.nextIndex));
    }
  }

  /** open never runs a link: there is no app next to the replica, so the caller gets the link instead. */
  open(): Promise<boolean> {
    return Promise.resolve(false);
  }
}

/**
 * singleFlight wraps an async step so that runs never overlap. A call waits for a run that starts after it was
 * made, since a run already under way may have fetched too early to see what the caller expects; calls made
 * before that run starts share it.
 */
export function singleFlight<T>(step: () => Promise<T>): () => Promise<T> {
  let tail: Promise<unknown> = Promise.resolve();
  let pending: Promise<T> | undefined;
  return () => {
    if (pending !== undefined) return pending;
    const run = tail.then(() => {
      pending = undefined;
      return step();
    });
    pending = run;
    tail = run.catch(() => undefined);
    return run;
  };
}
