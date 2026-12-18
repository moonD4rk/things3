import {
  CloudAuthError,
  CloudConflictError,
  CloudHttpError,
  CloudProtocolError,
} from "./errors.ts";
import { clientHeaders } from "./identity.ts";
import { parseAccount, parseCommitResult, parseHead, parseItemsPage } from "./wire.ts";
import type { Account, CommitBody, HistoryHead, ItemsPage } from "./wire.ts";

/** FetchInit is the subset of RequestInit the client uses. */
export interface FetchInit {
  readonly method: "GET" | "POST";
  readonly headers: Record<string, string>;
  readonly body?: string;
  readonly signal?: AbortSignal;
}

/** FetchResponse is the subset of Response the client reads. */
export interface FetchResponse {
  readonly status: number;
  text(): Promise<string>;
}

/** Fetch is the standard Fetch API, narrowed to what the client needs so any runtime's fetch fits. */
export type Fetch = (url: string, init: FetchInit) => Promise<FetchResponse>;

/** Credentials are the Things Cloud account's email and password. */
export interface Credentials {
  readonly email: string;
  readonly password: string;
}

/** CloudClientOptions configures a ThingsCloudClient. */
export interface CloudClientOptions {
  readonly fetch: Fetch;
  readonly appInstanceId: string;
  readonly baseUrl?: string;
  readonly timeoutMs?: number;
}

/** FetchedPage is a page of history together with the response text it was parsed from. */
export interface FetchedPage {
  readonly page: ItemsPage;
  readonly text: string;
}

/** thingsCloudUrl is the protocol's base URL. */
export const thingsCloudUrl = "https://cloud.culturedcode.com/version/1";

/** pushPriority is what the reference clients send with a commit, taken from captures of the Mac app. */
const pushPriority = "5";

/** ThingsCloudClient issues the requests of the Things Cloud protocol. */
export class ThingsCloudClient {
  readonly #fetch: Fetch;
  readonly #headers: Record<string, string>;
  readonly #baseUrl: string;
  readonly #timeoutMs: number;

  constructor(options: CloudClientOptions) {
    this.#fetch = options.fetch;
    this.#headers = clientHeaders(options.appInstanceId);
    this.#baseUrl = options.baseUrl ?? thingsCloudUrl;
    this.#timeoutMs = options.timeoutMs ?? 30_000;
  }

  /** account verifies the credentials and returns the account's history key. */
  async account(credentials: Credentials): Promise<Account> {
    const response = await this.#get(`/account/${encodeURIComponent(credentials.email)}`, {
      Authorization: `Password ${encodeURIComponent(credentials.password)}`,
    });
    if (response.status === 401 || response.status === 403)
      throw new CloudAuthError(response.status);
    return parseAccount(await json(response, "GET /account/{email}"));
  }

  /** head reads a history's head without fetching items. */
  async head(historyKey: string): Promise<HistoryHead> {
    const route = "GET /history/{key}";
    const response = await this.#get(`/history/${encodeURIComponent(historyKey)}`);
    return parseHead(await json(response, route));
  }

  /** items fetches the page of commits that starts at startIndex. */
  async items(historyKey: string, startIndex: number): Promise<FetchedPage> {
    const route = `GET /history/{key}/items?start-index=${startIndex}`;
    const response = await this.#get(
      `/history/${encodeURIComponent(historyKey)}/items?start-index=${startIndex}`,
    );
    const text = await body(response, route);
    return { page: parseItemsPage(parse(text, route)), text };
  }

  /**
   * commit appends one commit to a history on top of ancestorIndex, the head the caller has seen, and returns the
   * new head. A history that moved past the ancestor refuses the commit with CloudConflictError.
   */
  async commit(historyKey: string, ancestorIndex: number, changes: CommitBody): Promise<number> {
    const route = "POST /history/{key}/commit";
    const response = await this.#fetch(
      `${this.#baseUrl}/history/${encodeURIComponent(historyKey)}/commit?ancestor-index=${ancestorIndex}&_cnt=1`,
      {
        method: "POST",
        headers: {
          ...this.#headers,
          "Content-Type": "application/json; charset=UTF-8",
          "Content-Encoding": "UTF-8",
          "Push-Priority": pushPriority,
        },
        body: JSON.stringify(changes),
        signal: AbortSignal.timeout(this.#timeoutMs),
      },
    );
    if (response.status === 409) throw new CloudConflictError(ancestorIndex);
    return parseCommitResult(await json(response, route));
  }

  async #get(path: string, extra: Record<string, string> = {}): Promise<FetchResponse> {
    return this.#fetch(this.#baseUrl + path, {
      method: "GET",
      headers: { ...this.#headers, ...extra },
      signal: AbortSignal.timeout(this.#timeoutMs),
    });
  }
}

async function body(response: FetchResponse, route: string): Promise<string> {
  if (response.status < 200 || response.status > 299)
    throw new CloudHttpError(response.status, route);
  return response.text();
}

async function json(response: FetchResponse, route: string): Promise<unknown> {
  return parse(await body(response, route), route);
}

function parse(text: string, route: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new CloudProtocolError(`Things Cloud answered ${route} with text that is not JSON`);
  }
}
