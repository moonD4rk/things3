import type { Fetch, FetchInit, FetchResponse } from "../cloud/client.ts";
import type { CommitBody, WireChange } from "../cloud/wire.ts";
import { isRecord } from "../json.ts";

export type { WireChange } from "../cloud/wire.ts";

/** WireCommit maps identifiers to their changes. */
export type WireCommit = CommitBody;

/** ReceivedCommit is a commit a client posted: the head it built on and its body. */
export interface ReceivedCommit {
  readonly ancestorIndex: number;
  readonly body: WireCommit;
}

/** FakeThingsCloud serves an in-memory history over the protocol's routes, for tests. */
export class FakeThingsCloud {
  readonly email = "user@example.com";
  readonly password = "correct horse";
  historyKey = "history-key-1";
  pageSize = 2;
  schema = 301;
  readonly commits: WireCommit[] = [];
  readonly requests: string[] = [];
  /** failures answers the next requests with these statuses instead of serving them. */
  readonly failures: number[] = [];
  /** received lists every commit posted, accepted or not. */
  readonly received: ReceivedCommit[] = [];
  /** beforeCommit runs when a commit arrives, before it is checked, as another device writing first would. */
  beforeCommit: (() => void) | undefined;
  /** afterCommit runs once a commit is accepted, as another device writing right after would. */
  afterCommit: (() => void) | undefined;
  /** lostResponses accepts the next commits but fails their requests, as a dropped connection does. */
  lostResponses = 0;

  readonly fetch: Fetch = (url: string, init: FetchInit): Promise<FetchResponse> => {
    const path = url.replace(/^https:\/\/cloud\.culturedcode\.com\/version\/1/u, "");
    this.requests.push(`${init.method} ${path}`);
    if (init.method === "POST") return this.#commit(path, init);
    return Promise.resolve(this.#answer(path, init));
  };

  /** append adds commits to the end of the history. */
  append(...commits: WireCommit[]): void {
    this.commits.push(...commits);
  }

  /** replaceHistory starts a new history under a new key, as an account reset does. */
  replaceHistory(...commits: WireCommit[]): void {
    this.historyKey = `${this.historyKey}-next`;
    this.commits.splice(0, this.commits.length, ...commits);
  }

  #commit(path: string, init: FetchInit): Promise<FetchResponse> {
    const failure = this.failures.shift();
    if (failure !== undefined) return Promise.resolve(respond(failure, ""));
    const route = /^\/history\/([^/?]+)\/commit\?ancestor-index=(\d+)&_cnt=1$/u.exec(path);
    const body: unknown = JSON.parse(init.body ?? "null");
    if (
      route?.[1] === undefined ||
      decodeURIComponent(route[1]) !== this.historyKey ||
      init.headers["Content-Type"] !== "application/json; charset=UTF-8" ||
      !isCommitBody(body)
    ) {
      return Promise.resolve(respond(400, ""));
    }
    const ancestorIndex = Number(route[2]);
    this.received.push({ ancestorIndex, body });
    this.beforeCommit?.();
    if (ancestorIndex !== this.commits.length) return Promise.resolve(respond(409, ""));
    this.commits.push(body);
    this.afterCommit?.();
    if (this.lostResponses > 0) {
      this.lostResponses -= 1;
      return Promise.reject(new TypeError("fetch failed: connection reset"));
    }
    return Promise.resolve(json({ "server-head-index": ancestorIndex + 1 }));
  }

  #answer(path: string, init: FetchInit): FetchResponse {
    const failure = this.failures.shift();
    if (failure !== undefined) return respond(failure, "");
    const account = /^\/account\/([^/]+)$/u.exec(path);
    if (account?.[1] !== undefined) {
      const expected = `Password ${encodeURIComponent(this.password)}`;
      if (
        decodeURIComponent(account[1]) !== this.email ||
        init.headers["Authorization"] !== expected
      ) {
        return respond(401, "");
      }
      return json({
        "SLA-version-accepted": "1",
        email: this.email,
        "history-key": this.historyKey,
        issues: [],
        "maildrop-email": null,
        status: "SYAccountStatusActive",
      });
    }
    const history = /^\/history\/([^/?]+)(\/items\?start-index=(\d+))?$/u.exec(path);
    if (history?.[1] === undefined || decodeURIComponent(history[1]) !== this.historyKey) {
      return respond(400, "");
    }
    if (history[3] === undefined) {
      return json({
        "is-empty": this.commits.length === 0,
        "latest-schema-version": this.schema,
        "latest-server-index": this.commits.length,
        "latest-total-content-size": 0,
      });
    }
    const start = Number(history[3]);
    if (start > this.commits.length) return respond(400, "");
    return json({
      items: this.commits.slice(start, start + this.pageSize),
      "current-item-index": this.commits.length,
      schema: this.schema,
      "start-total-content-size": 0,
      "end-total-content-size": 0,
      "latest-total-content-size": 0,
    });
  }
}

function isCommitBody(body: unknown): body is WireCommit {
  if (!isRecord(body)) return false;
  return Object.values(body).every(
    (change) =>
      isRecord(change) &&
      typeof change["t"] === "number" &&
      typeof change["e"] === "string" &&
      isRecord(change["p"]),
  );
}

function json(body: unknown): FetchResponse {
  return respond(200, JSON.stringify(body));
}

function respond(status: number, text: string): FetchResponse {
  return { status, text: () => Promise.resolve(text) };
}

/** create builds a create change. */
export function create(e: string, p: Readonly<Record<string, unknown>>): WireChange {
  return { t: 0, e, p };
}

/** modify builds a modify change. */
export function modify(e: string, p: Readonly<Record<string, unknown>>): WireChange {
  return { t: 1, e, p };
}

/** remove builds a delete change. */
export function remove(e: string): WireChange {
  return { t: 2, e, p: {} };
}

/** fullText builds a full-text note. */
export function fullText(text: string): Readonly<Record<string, unknown>> {
  return { _t: "tx", t: 1, ch: 0, v: text };
}

/** delta builds a note delta of one patch at UTF-8 byte offsets. */
export function delta(
  position: number,
  length: number,
  replacement: string,
): Readonly<Record<string, unknown>> {
  return { _t: "tx", t: 2, ps: [{ p: position, l: length, r: replacement }] };
}
