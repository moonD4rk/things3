import { isRecord } from "../json.ts";
import { CloudProtocolError } from "./errors.ts";

/** Operation is the `t` of a history item: what it does to the object it names. */
export const Operation = Object.freeze({ create: 0, modify: 1, delete: 2 });

/** WireItem is one change in a commit: `t`, `e` and `p` on the wire. */
export interface WireItem {
  readonly operation: number;
  readonly kind: string;
  readonly properties: Readonly<Record<string, unknown>>;
}

/** Commit maps the identifier of each object a commit touches to its change, in wire order. */
export type Commit = ReadonlyMap<string, WireItem>;

/** WireChange is one change as a commit body carries it: operation `t`, entity kind `e`, properties `p`. */
export interface WireChange {
  readonly t: number;
  readonly e: string;
  readonly p: Readonly<Record<string, unknown>>;
}

/** CommitBody maps each identifier a commit touches to its change; a map, so an object appears once. */
export type CommitBody = Readonly<Record<string, WireChange>>;

/** Account is the part of the account record the client uses. */
export interface Account {
  readonly status: string;
  readonly historyKey: string;
}

/** HistoryHead describes a history without its items. */
export interface HistoryHead {
  readonly latestServerIndex: number;
  readonly latestSchemaVersion: number;
  readonly isEmpty: boolean;
}

/** ItemsPage is one page of commits; currentItemIndex is the head of the history when it was served. */
export interface ItemsPage {
  readonly commits: readonly Commit[];
  readonly currentItemIndex: number;
  readonly schema: number;
}

/** entityName drops the version suffix of an entity kind: `Task7` is a `Task`. */
export function entityName(kind: string): string {
  return kind.replace(/\d+$/u, "");
}

/** parseAccount reads the response to `GET /account/{email}`. */
export function parseAccount(body: unknown): Account {
  const record = requireRecord(body, "account");
  return {
    status: requireString(record, "status", "account"),
    historyKey: requireString(record, "history-key", "account"),
  };
}

/** parseHead reads the response to `GET /history/{key}`. */
export function parseHead(body: unknown): HistoryHead {
  const record = requireRecord(body, "history");
  const isEmpty = record["is-empty"];
  if (typeof isEmpty !== "boolean") throw new CloudProtocolError("history has no boolean is-empty");
  return {
    latestServerIndex: requireIndex(record, "latest-server-index", "history"),
    latestSchemaVersion: requireIndex(record, "latest-schema-version", "history"),
    isEmpty,
  };
}

/** parseCommitResult reads the response to `POST /history/{key}/commit`: the new head of the history. */
export function parseCommitResult(body: unknown): number {
  return requireIndex(requireRecord(body, "commit result"), "server-head-index", "commit result");
}

/** parseItemsPage reads the response to `GET /history/{key}/items`. */
export function parseItemsPage(body: unknown): ItemsPage {
  const record = requireRecord(body, "items page");
  const items = record["items"];
  if (!Array.isArray(items)) throw new CloudProtocolError("items page has no items array");
  return {
    commits: items.map((commit: unknown, index) => parseCommit(commit, `items[${index}]`)),
    currentItemIndex: requireIndex(record, "current-item-index", "items page"),
    schema: requireIndex(record, "schema", "items page"),
  };
}

function parseCommit(value: unknown, where: string): Commit {
  const record = requireRecord(value, where);
  const commit = new Map<string, WireItem>();
  for (const [id, change] of Object.entries(record)) {
    const item = requireRecord(change, `a change in ${where}`);
    const operation = item["t"];
    if (typeof operation !== "number" || !Number.isInteger(operation)) {
      throw new CloudProtocolError(`a change in ${where} has no integer t`);
    }
    const kind = item["e"] ?? "";
    if (typeof kind !== "string")
      throw new CloudProtocolError(`a change in ${where} has a non-string e`);
    const properties = requireRecord(item["p"] ?? {}, `a change in ${where}`);
    commit.set(id, { operation, kind, properties });
  }
  return commit;
}

function requireRecord(value: unknown, what: string): Record<string, unknown> {
  if (!isRecord(value)) throw new CloudProtocolError(`${what} is not a JSON object`);
  return value;
}

function requireString(record: Record<string, unknown>, key: string, what: string): string {
  const value = record[key];
  if (typeof value !== "string") throw new CloudProtocolError(`${what} has no string ${key}`);
  return value;
}

function requireIndex(record: Record<string, unknown>, key: string, what: string): number {
  const value = record[key];
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new CloudProtocolError(`${what} has no non-negative integer ${key}`);
  }
  return value;
}
