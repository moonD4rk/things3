import type { Fetch, FetchInit, FetchResponse } from "../cloud/client.ts";

/** WireChange is a history item as Things Cloud sends it. */
export interface WireChange {
  readonly t: number;
  readonly e: string;
  readonly p: Readonly<Record<string, unknown>>;
}

/** WireCommit maps identifiers to their changes. */
export type WireCommit = Readonly<Record<string, WireChange>>;

/** FakeThingsCloud serves an in-memory history over the protocol's read routes, for tests. */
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

  readonly fetch: Fetch = (url: string, init: FetchInit): Promise<FetchResponse> => {
    const path = url.replace(/^https:\/\/cloud\.culturedcode\.com\/version\/1/u, "");
    this.requests.push(`${init.method} ${path}`);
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
