import { exports } from "cloudflare:workers";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { describe, expect, it, vi } from "vitest";
import type { FetchInit } from "../../core/cloud/client.ts";
import type { CommitBody, WireChange } from "../../core/cloud/wire.ts";
import { isRecord } from "../../core/json.ts";
import { create, FakeThingsCloud } from "../../core/testing/fake-cloud.ts";

const endpoint = "https://example.com/mcp";
const firstCommit: CommitBody = {
  T1: create("Task6", { tt: "Plan", tp: 0, ss: 0, st: 0, tr: false, ix: 0, cd: 1, md: 1 }),
};

// The Durable Object runs in the test's isolate, so its requests to Things Cloud reach the fake.
function serveCloud(cloud: FakeThingsCloud): void {
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const request = new Request(input, init);
    const method = request.method === "POST" ? "POST" : "GET";
    // Headers keep the case the client gave them; a Request would lowercase their names.
    const headers: Record<string, string> = {};
    const given: unknown = init?.headers;
    if (isRecord(given))
      for (const [name, value] of Object.entries(given)) headers[name] = String(value);
    const forwarded: FetchInit = {
      method,
      headers,
      ...(method === "POST" ? { body: await request.text() } : {}),
    };
    const answer = await cloud.fetch(request.url, forwarded);
    return new Response(await answer.text(), { status: answer.status });
  });
}

async function connect(token: string, headers: Record<string, string> = {}): Promise<Client> {
  const transport = new StreamableHTTPClientTransport(new URL(endpoint), {
    fetch: (url, init) => exports.default.fetch(new Request(url, init)),
    requestInit: { headers: { ...headers, Authorization: `Bearer ${token}` } },
  });
  const client = new Client({ name: "test", version: "0" });
  await client.connect(transport);
  return client;
}

describe("the MCP endpoint of the Worker", () => {
  it.for([
    { name: "no token", headers: {} },
    { name: "a wrong token", headers: { Authorization: "Bearer wrong" } },
  ])("refuses a request with $name", async ({ headers }) => {
    const response = await exports.default.fetch(
      new Request(endpoint, { method: "POST", headers, body: "{}" }),
    );
    expect(response.status).toBe(401);
    expect(response.headers.get("WWW-Authenticate")).toBe('Bearer realm="things3"');
  });

  it.for(["/", "/spike/stats", "/mcp/"])("answers %s as not found", async (path) => {
    const response = await exports.default.fetch(`https://example.com${path}`, {
      headers: { Authorization: "Bearer test-token" },
    });
    expect(response.status).toBe(404);
  });

  it.for([
    { name: "alone", headers: {} },
    { name: "with a forged grant of full access", headers: { "things3-access": "full" } },
  ])("serves only the read tools to the read token $name", async ({ headers }) => {
    const cloud = new FakeThingsCloud();
    cloud.append(firstCommit);
    serveCloud(cloud);
    const client = await connect("read-token", headers);
    const { tools } = await client.listTools();
    const inbox = await client.callTool({ name: "list_todos", arguments: { view: "inbox" } });
    const added = client.callTool({ name: "add_todo", arguments: { title: "Sneak" } });
    await expect(added).rejects.toThrow("Tool add_todo not found");
    await client.close();

    expect(tools.map((tool) => tool.name).toSorted()).toEqual([
      "get",
      "list_areas",
      "list_projects",
      "list_tags",
      "list_todos",
      "search",
    ]);
    expect(inbox.structuredContent).toMatchObject({ success: true, total: 1 });
    expect(cloud.requests.some((request) => request.startsWith("POST "))).toBe(false);
  });

  it("serves the tools from the replica, synced before the call", async () => {
    const cloud = new FakeThingsCloud();
    cloud.append(firstCommit);
    serveCloud(cloud);
    const client = await connect("test-token");
    const { tools } = await client.listTools();
    const inbox = await client.callTool({ name: "list_todos", arguments: { view: "inbox" } });
    const opened = await client.callTool({ name: "open", arguments: { view: "today" } });
    const refused = await client.callTool({ name: "list_todos", arguments: { view: "nowhere" } });
    await client.close();

    expect(tools.map((tool) => tool.name).toSorted()).toEqual([
      "add_project",
      "add_todo",
      "complete",
      "edit",
      "get",
      "list_areas",
      "list_projects",
      "list_tags",
      "list_todos",
      "move",
      "open",
      "schedule",
      "search",
    ]);
    expect(inbox.structuredContent).toMatchObject({
      success: true,
      total: 1,
      items: [{ uuid: "T1", title: "Plan" }],
    });
    expect(opened.structuredContent).toEqual({
      success: true,
      verified: false,
      message: "today",
      url: "things:///show?id=today",
      opened: false,
    });
    expect(refused.isError).toBe(true);
    expect(cloud.requests.some((request) => request.startsWith("GET /history/"))).toBe(true);
  });
});

describe("the test environment", () => {
  it("answers a request that escapes the fakes without reaching the network", async () => {
    const response = await fetch("https://cloud.culturedcode.com/version/1/account/x");
    expect(response.status).toBe(599);
  });
});

function bulkCommit(): CommitBody {
  const bulk: Record<string, WireChange> = { G1: create("Tag4", { tt: "Bulk" }) };
  for (let index = 0; index < 120; index += 1) {
    bulk[`B${index}`] = create("Task6", {
      tt: `Bulk ${index}`,
      tp: 0,
      ss: 0,
      st: 1,
      tr: false,
      ix: index,
      cd: 1,
      md: 1,
      tg: ["G1"],
    });
  }
  return bulk;
}

describe("Durable Object SQL limits", () => {
  it("answers past 100 bound parameters and 50-byte patterns", async () => {
    const cloud = new FakeThingsCloud();
    // The account's object keeps its replica between tests, so the history continues the first test's.
    cloud.append(firstCommit, bulkCommit());
    serveCloud(cloud);
    const client = await connect("test-token");
    const anytime = await client.callTool({
      name: "list_todos",
      arguments: { view: "anytime", limit: 100, tag: "bulk" },
    });
    const long = "x".repeat(120);
    const searched = await client.callTool({ name: "search", arguments: { query: long } });
    const got = await client.callTool({ name: "get", arguments: { id: long } });
    await client.close();

    expect(anytime.structuredContent).toMatchObject({ success: true, total: 120, pages: 2 });
    const items = isRecord(anytime.structuredContent) ? anytime.structuredContent["items"] : [];
    expect(
      Array.isArray(items) &&
        items.every(
          (item) => isRecord(item) && Array.isArray(item["tags"]) && item["tags"][0] === "Bulk",
        ),
    ).toBe(true);
    expect(searched.structuredContent).toMatchObject({ success: true, total: 0 });
    expect(got.structuredContent).toMatchObject({ success: false, error: { code: "not_found" } });
  });
});

describe("writes from the Durable Object", () => {
  it("commit on top of the replica's head and read the change back", async () => {
    const cloud = new FakeThingsCloud();
    cloud.append(firstCommit, bulkCommit());
    serveCloud(cloud);
    const client = await connect("test-token");
    const added = await client.callTool({
      name: "add_todo",
      arguments: { title: "From the Worker", tags: ["Bulk"], when: "anytime" },
    });
    const completed = await client.callTool({
      name: "complete",
      arguments: { target: "Plan", status: "completed" },
    });
    await client.close();

    expect(added.structuredContent).toMatchObject({
      success: true,
      verified: true,
      item: { title: "From the Worker", tags: ["Bulk"], start: "anytime" },
    });
    expect(completed.structuredContent).toMatchObject({
      success: true,
      verified: true,
      item: { title: "Plan", status: "completed" },
    });
    expect(cloud.received.map((commit) => commit.ancestorIndex)).toEqual([2, 3]);
    expect(cloud.commits).toHaveLength(4);
  });
});
