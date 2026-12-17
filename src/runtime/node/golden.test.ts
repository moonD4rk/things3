import { readdirSync, readFileSync } from "node:fs";
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Backend } from "../../core/backend.ts";
import { isRecord } from "../../core/json.ts";
import { Calendar } from "../../core/readmodel/calendar.ts";
import { ReadModel } from "../../core/readmodel/store.ts";
import { readAuthToken, SchemeWriter } from "../../core/scheme/writer.ts";
import { createServer } from "../../core/tools/server.ts";
import { fixturePath } from "./fixture.ts";
import { NodeSqlDatabase } from "./sqlite.ts";

const goldenDirectory = new URL("../../../testdata/golden/", import.meta.url);
const readTools = ["list_todos", "list_projects", "list_areas", "list_tags", "search", "get"];
const writeTools = ["add_todo", "add_project", "complete", "schedule", "move", "edit"];
const allTools = [...readTools, ...writeTools, "open"];

interface Golden {
  readonly name: string;
  readonly tool: string;
  readonly arguments: Record<string, unknown>;
  readonly result: unknown;
  readonly is_error?: boolean;
  readonly urls: readonly string[];
}

function readJson(path: string): unknown {
  return JSON.parse(readFileSync(new URL(path, goldenDirectory), "utf8"));
}

function golden(path: string): Golden {
  const value = readJson(path);
  if (!isRecord(value) || typeof value["tool"] !== "string" || !isRecord(value["arguments"])) {
    throw new Error(`malformed golden file ${path}`);
  }
  const urls = Array.isArray(value["urls"]) ? value["urls"].map(String) : [];
  return {
    name: path.replace(/\.json$/u, ""),
    tool: value["tool"],
    arguments: value["arguments"],
    result: value["result"],
    ...(value["is_error"] === true ? { is_error: true } : {}),
    urls,
  };
}

const meta = readJson("meta.json");
if (!isRecord(meta) || typeof meta["now"] !== "string" || typeof meta["time_zone"] !== "string") {
  throw new Error("malformed golden meta.json");
}
const now = Date.parse(meta["now"]);
const calendar = new Calendar(meta["time_zone"]);
const opened: string[] = [];
const sent: string[] = [];
const clock = { now: () => now };

async function connect(readOnly: boolean): Promise<{ client: Client; close: () => Promise<void> }> {
  const db = new NodeSqlDatabase(fixturePath, { readOnly: true });
  const model = new ReadModel(db, clock, calendar);
  const backend: Backend = {
    kind: "local",
    model,
    prepare: () => Promise.resolve(),
    open: (url) => {
      opened.push(url);
      return Promise.resolve(true);
    },
    // Writes are recorded, never sent, and confirmation looks once, as in the Go generator.
    writer: new SchemeWriter({
      model,
      token: () => readAuthToken(db),
      run: (url) => {
        sent.push(url);
        return Promise.resolve();
      },
      confirm: { budget: 0, interval: 0, clock, sleep: () => Promise.resolve() },
    }),
  };
  const server = createServer(backend, { version: "test", readOnly });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: "golden", version: "test" });
  await client.connect(clientTransport);
  return {
    client,
    close: async () => {
      await client.close();
      db.close();
    },
  };
}

describe("golden answers of the Go server", () => {
  let session: Awaited<ReturnType<typeof connect>>;
  beforeAll(async () => {
    session = await connect(false);
  });
  afterAll(async () => {
    await session.close();
  });

  const cases = allTools.flatMap((tool) =>
    readdirSync(new URL(`${tool}/`, goldenDirectory))
      .filter((name) => name.endsWith(".json"))
      .map((name) => golden(`${tool}/${name}`)),
  );

  it.each(cases.filter((want) => want.is_error === true).map((want) => [want.name, want]))(
    "%s is refused by the schema",
    async (_name, want) => {
      const answer = await session.client.callTool({ name: want.tool, arguments: want.arguments });
      expect(answer.isError).toBe(true);
    },
  );

  it.each(
    cases
      .filter((want) => want.is_error !== true && want.tool !== "open")
      .map((want) => [want.name, want]),
  )("%s", async (_name, want) => {
    sent.length = 0;
    const answer = await session.client.callTool({ name: want.tool, arguments: want.arguments });
    expect(answer.isError ?? false).toBe(false);
    expect(answer.structuredContent).toEqual(want.result);
    expect(sent).toEqual(want.urls);
  });

  it.each(
    cases
      .filter((want) => want.is_error !== true && want.tool === "open")
      .map((want) => [want.name, want]),
  )("%s", async (_name, want) => {
    opened.length = 0;
    const answer = await session.client.callTool({ name: want.tool, arguments: want.arguments });
    const structured = isRecord(answer.structuredContent) ? answer.structuredContent : {};
    const { url, opened: wasOpened, ...rest } = structured;
    expect(rest).toEqual(want.result);
    expect(opened).toEqual(want.urls);
    expect(url).toEqual(want.urls[0]);
    expect(wasOpened).toEqual(want.urls.length > 0 ? true : undefined);
  });
});

describe("tool list", () => {
  it.each([
    [false, "server.json"],
    [true, "server_read_only.json"],
  ])("advertises the Go server's schemas (read-only %s)", async (readOnly, file) => {
    const session = await connect(readOnly);
    const listed = await session.client.listTools();
    await session.close();
    const want = readJson(file);
    const wantTools = isRecord(want) && Array.isArray(want["tools"]) ? want["tools"] : [];
    const expected = new Map<string, Record<string, unknown>>(
      wantTools.filter(isRecord).map((tool) => [String(tool["name"]), tool]),
    );
    const names = listed.tools.map((tool) => tool.name).toSorted();
    expect(names).toEqual((readOnly ? readTools : allTools).toSorted());
    for (const tool of listed.tools) {
      const reference = expected.get(tool.name);
      expect(tool.description, tool.name).toEqual(reference?.["description"]);
      expect(tool.inputSchema, tool.name).toEqual(reference?.["inputSchema"]);
    }
    for (const tool of listed.tools.filter((listedTool) => listedTool.name !== "open")) {
      expect(tool.outputSchema, tool.name).toEqual(expected.get(tool.name)?.["outputSchema"]);
    }
  });
});

describe("open output schema", () => {
  it("adds the link and whether it was followed to the Go result", async () => {
    const session = await connect(false);
    const listed = await session.client.listTools();
    await session.close();
    const reference = readJson("server.json");
    const tools =
      isRecord(reference) && Array.isArray(reference["tools"]) ? reference["tools"] : [];
    const goOpen = tools.filter(isRecord).find((tool) => tool["name"] === "open");
    const goOutput = isRecord(goOpen?.["outputSchema"]) ? goOpen["outputSchema"] : {};
    const goProperties = isRecord(goOutput["properties"]) ? goOutput["properties"] : {};
    const ours = listed.tools.find((tool) => tool.name === "open")?.outputSchema ?? {};
    const properties = isRecord(ours["properties"]) ? ours["properties"] : {};
    expect(Object.keys(properties).toSorted()).toEqual(
      [...Object.keys(goProperties), "url", "opened"].toSorted(),
    );
    expect(ours["required"]).toEqual(goOutput["required"]);
  });
});
