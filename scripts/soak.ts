import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { systemClock } from "../src/core/clock.ts";
import { CloudBackend, coalesceRuns } from "../src/core/cloud-backend.ts";
import { ThingsCloudClient } from "../src/core/cloud/client.ts";
import { randomIdentifier } from "../src/core/cloud/identifier.ts";
import { isRecord } from "../src/core/json.ts";
import { addDays, Calendar } from "../src/core/readmodel/calendar.ts";
import { syncReplica } from "../src/core/sync/sync.ts";
import { createServer } from "../src/core/tools/server.ts";
import { stderrLogger } from "../src/runtime/node/logger.ts";
import { NodeSqlDatabase } from "../src/runtime/node/sqlite.ts";

const usage = `usage: node scripts/soak.ts [--rounds N] [--replica PATH]

Soaks the cloud writes of RFC 021 (section 6, gate 4) against a disposable Things Cloud account, named by
THINGS_EMAIL and THINGS_PASSWORD. It refuses to start unless the account has an area titled "things3 soak",
and it writes only inside that area. Each round performs every write the tools offer, with identifiers that
start with a zero byte every other time, and stops at the first write that does not verify. A tag titled
"things3 soak", when the account has one, is used for the tag steps.

Afterwards, in the Things app signed in to the same account: let it sync, open every item the run created,
quit and relaunch the app, and check that each shows the state the run printed.`;

const soakArea = "things3 soak";
const soakTag = "things3 soak";

type Answer = Record<string, unknown>;

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      rounds: { type: "string", default: "1" },
      replica: { type: "string" },
      help: { type: "boolean", default: false },
    },
  });
  if (values.help) {
    console.log(usage);
    return;
  }
  const email = process.env["THINGS_EMAIL"] ?? "";
  const password = process.env["THINGS_PASSWORD"] ?? "";
  if (email === "" || password === "")
    throw new Error("THINGS_EMAIL and THINGS_PASSWORD must be set");
  const rounds = Number(values.rounds);
  if (!Number.isInteger(rounds) || rounds < 1) throw new Error("--rounds takes a positive integer");

  const path =
    values.replica ?? join(mkdtempSync(join(tmpdir(), "things3-soak-")), "replica.sqlite");
  using db = new NodeSqlDatabase(path);
  const client = new ThingsCloudClient({
    fetch: (url, init) => fetch(url, init),
    appInstanceId: "things3-soak",
  });
  const sync = coalesceRuns(() =>
    syncReplica({
      db,
      client,
      credentials: () => ({ email, password }),
      clock: systemClock,
      logger: stderrLogger,
    }),
  );
  let made = 0;
  const backend = new CloudBackend({
    db,
    clock: systemClock,
    calendar: new Calendar(Intl.DateTimeFormat().resolvedOptions().timeZone),
    sync,
    writes: client,
    logger: stderrLogger,
    createIdentifier: () =>
      randomIdentifier((bytes) => {
        crypto.getRandomValues(bytes);
        made += 1;
        if (made % 2 === 1) bytes[0] = 0;
      }),
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await createServer(backend, { version: "soak" }).connect(serverTransport);
  const mcp = new Client({ name: "things3-soak", version: "0" });
  await mcp.connect(clientTransport);
  await using session = new AsyncDisposableStack();
  session.defer(() => mcp.close());
  const area = (await everything(mcp, "list_areas")).find((item) => item["title"] === soakArea);
  if (area === undefined) {
    throw new Error(`refusing to write: the account has no area titled "${soakArea}"`);
  }
  const tagged = (await everything(mcp, "list_tags")).some((item) => item["title"] === soakTag);
  for (let round = 1; round <= rounds; round += 1) await soak(mcp, round, tagged, backend);
  console.log(`soak passed: ${rounds} round(s), ${made} identifiers created`);
}

// Lists page at 100 items at most, so a long list takes several calls.
async function everything(mcp: Client, tool: string): Promise<Record<string, unknown>[]> {
  const items: Record<string, unknown>[] = [];
  for (let page = 1; ; page += 1) {
    const answer = await call(mcp, tool, { limit: 100, page }, false);
    items.push(...list(answer["items"]));
    if (!(page < Number(answer["pages"]))) return items;
  }
}

async function soak(
  mcp: Client,
  round: number,
  tagged: boolean,
  backend: CloudBackend,
): Promise<void> {
  const today = backend.model.today();
  const name = `Soak ${round}`;
  const project = uuid(
    await call(mcp, "add_project", {
      title: `${name} project`,
      notes: "Notes: café ☕ 日本語 😀",
      area: soakArea,
      todos: [`${name} first`, `${name} second`],
    }),
  );
  const todo = uuid(
    await call(mcp, "add_todo", {
      title: `${name} todo`,
      notes: "First line\nSecond line – naïve",
      project,
      when: "today",
      reminder: "09:30",
      deadline: addDays(today, 3),
      checklist: ["one", "two", "three"],
      ...(tagged ? { tags: [soakTag] } : {}),
    }),
  );
  await call(mcp, "schedule", { target: todo, when: "evening" });
  await call(mcp, "schedule", { target: todo, when: addDays(today, 1), reminder: "18:00" });
  await call(mcp, "schedule", { target: todo, when: "someday" });
  await call(mcp, "schedule", { target: todo, when: "anytime" });
  await call(mcp, "schedule", { target: todo, when: "today" });
  await call(mcp, "edit", { target: todo, title: `${name} todo renamed` });
  await call(mcp, "edit", { target: todo, prepend_notes: "Top ", append_notes: " end ✓" });
  await call(mcp, "edit", { target: todo, notes: "Replaced notes 😀" });
  await call(mcp, "edit", { target: todo, deadline: addDays(today, 7), reminder: "07:45" });
  await call(mcp, "edit", { target: todo, clear_deadline: true });
  await call(mcp, "edit", {
    target: todo,
    prepend_checklist: ["zero"],
    append_checklist: ["four"],
  });
  await call(mcp, "edit", { target: todo, checklist: ["fresh one", "fresh two"] });
  await call(mcp, "edit", { target: todo, clear_checklist: true });
  if (tagged) {
    await call(mcp, "edit", { target: todo, clear_tags: true });
    await call(mcp, "edit", { target: todo, add_tags: [soakTag] });
  }
  await call(mcp, "edit", { target: todo, clear_notes: true });
  await call(mcp, "move", { target: todo, to: soakArea });
  await call(mcp, "move", { target: todo, to: project });
  await call(mcp, "complete", { target: todo, status: "completed" });
  await call(mcp, "complete", { target: todo, status: "incomplete" });
  await call(mcp, "complete", { target: todo, status: "canceled" });
  await call(mcp, "complete", { target: `${name} first`, status: "completed" });
  await call(mcp, "complete", { target: `${name} second`, status: "completed" });
  await call(mcp, "edit", { target: project, title: `${name} project done` });
  await call(mcp, "complete", { target: project, status: "completed" });
  console.log(`round ${round}: project ${project}, todo ${todo}`);
}

async function call(
  mcp: Client,
  name: string,
  args: Record<string, unknown>,
  write = true,
): Promise<Answer> {
  const answer = await mcp.callTool({ name, arguments: args });
  const content = isRecord(answer.structuredContent) ? answer.structuredContent : {};
  if (content["success"] !== true || (write && content["verified"] !== true)) {
    throw new Error(`${name} ${JSON.stringify(args)} did not verify: ${JSON.stringify(content)}`);
  }
  if (write) console.log(`ok ${name} ${JSON.stringify(args)}`);
  return content;
}

function uuid(answer: Answer): string {
  const item = answer["item"];
  const id = isRecord(item) ? item["uuid"] : undefined;
  if (typeof id !== "string") throw new Error("a write reported no item");
  return id;
}

function list(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.filter(isRecord) : [];
}

try {
  await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
