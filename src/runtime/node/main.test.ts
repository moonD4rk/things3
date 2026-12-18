import { spawnSync } from "node:child_process";
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { describe, expect, it } from "vitest";
import { isRecord } from "../../core/json.ts";
import { version } from "../../core/version.ts";
import { fixturePath } from "./fixture.ts";

const entry = fileURLToPath(new URL("main.ts", import.meta.url));
const initialize = {
  protocolVersion: "2025-06-18",
  capabilities: {},
  clientInfo: { name: "test", version: "0" },
};

function run(...args: string[]): { status: number | null; stdout: string; stderr: string } {
  return runWith({}, ...args);
}

function runWith(
  env: Record<string, string>,
  ...args: string[]
): { status: number | null; stdout: string; stderr: string } {
  return spawnSync(process.execPath, [entry, ...args], {
    encoding: "utf8",
    env: { ...process.env, THINGSDB: "", THINGS_BACKEND: "", ...env },
    timeout: 20_000,
  });
}

async function connect(...flags: string[]): Promise<Client> {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [entry, "mcp", "--db", fixturePath, ...flags],
    env: { TZ: "America/New_York" },
    stderr: "pipe",
  });
  const client = new Client({ name: "test", version: "0" });
  await client.connect(transport);
  return client;
}

describe("the things3 command", () => {
  it("prints its version, the one package.json declares", () => {
    const result = run("version");
    const manifest: unknown = JSON.parse(
      readFileSync(new URL("../../../package.json", import.meta.url), "utf8"),
    );
    expect(result.status).toBe(0);
    expect(result.stdout).toBe(`things3 ${version}\n`);
    expect(isRecord(manifest) ? manifest["version"] : undefined).toBe(version);
  });

  it.each([
    [["bogus"], 'unknown command "bogus"'],
    [["mcp", "--max-limit=-1"], "invalid --max-limit -1"],
    [["mcp", "--log-level", "loud"], 'invalid log level "loud"'],
    [["mcp", "--backend", "remote"], 'invalid backend "remote"'],
    [["mcp", "--unknown"], "--unknown"],
  ])("refuses %j as a usage error", (args, message) => {
    const result = run(...args);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain(message);
  });

  it("fails when the database is not where it was pointed", () => {
    const result = run("mcp", "--db", "/nonexistent/main.sqlite");
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("database not found: /nonexistent/main.sqlite");
  });

  it("refuses a time zone it does not know", () => {
    const result = runWith({ THINGS_TIMEZONE: "Mars/Olympus" }, "mcp", "--db", fixturePath);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("THINGS_TIMEZONE must name an IANA time zone");
  });

  it("serves the tools over stdio, the writes included", async () => {
    const client = await connect();
    const { tools } = await client.listTools();
    const answer = await client.callTool({ name: "list_areas", arguments: {} });
    await client.close();
    expect(tools.map((tool) => tool.name)).toEqual(expect.arrayContaining(["open", "edit"]));
    expect(answer.structuredContent).toMatchObject({ success: true, page: 1 });
  });

  it("leaves open and the writes out when read-only, since they act on the app", async () => {
    const client = await connect("--read-only");
    const { tools } = await client.listTools();
    await client.close();
    const names = tools.map((tool) => tool.name);
    expect(names).not.toContain("open");
    expect(names).not.toContain("add_todo");
  });

  // A file ends without closing, unlike a pipe; an empty TZ is UTC, as in Go.
  it("answers a file of requests and exits cleanly at its end", () => {
    const requests = [
      { jsonrpc: "2.0", id: 1, method: "initialize", params: initialize },
      { jsonrpc: "2.0", method: "notifications/initialized" },
      { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "list_tags", arguments: {} } },
    ];
    const folder = mkdtempSync(join(tmpdir(), "things3-stdin-"));
    const path = join(folder, "requests.jsonl");
    writeFileSync(path, requests.map((request) => JSON.stringify(request)).join("\n") + "\n");
    const input = openSync(path, "r");
    try {
      const result = spawnSync(process.execPath, [entry, "mcp", "--db", fixturePath], {
        encoding: "utf8",
        stdio: [input, "pipe", "pipe"],
        env: { ...process.env, THINGSDB: "", THINGS_BACKEND: "", TZ: "" },
        timeout: 20_000,
      });
      expect(result.status).toBe(0);
      const answers = result.stdout
        .trim()
        .split("\n")
        .map((line): unknown => JSON.parse(line));
      expect(answers).toHaveLength(2);
      expect(answers[1]).toMatchObject({ id: 2, result: { structuredContent: { success: true } } });
    } finally {
      closeSync(input);
      rmSync(folder, { recursive: true, force: true });
    }
  });
});
