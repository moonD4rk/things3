import { describe, expect, it } from "vitest";
import { CloudBackend, coalesceRuns } from "../../../core/cloud-backend.ts";
import { ThingsCloudClient } from "../../../core/cloud/client.ts";
import { encodeBase58 } from "../../../core/cloud/identifier.ts";
import type { WireChange } from "../../../core/cloud/wire.ts";
import { isRecord } from "../../../core/json.ts";
import { Calendar } from "../../../core/readmodel/calendar.ts";
import { syncReplica } from "../../../core/sync/sync.ts";
import { create, FakeThingsCloud, fullText } from "../../../core/testing/fake-cloud.ts";
import { NodeSqlDatabase } from "../sqlite.ts";
import { runCli } from "./cli.ts";
import type { Environment } from "./context.ts";
import { fakeHost } from "./fake-host.ts";

const now = Date.parse("2026-12-17T12:00:00Z");

function task(p: Record<string, unknown>): WireChange {
  return create("Task7", {
    tp: 0,
    ss: 0,
    st: 1,
    sb: 0,
    tr: false,
    ix: 0,
    cd: 1,
    md: 1,
    nt: fullText(""),
    ...p,
  });
}

/** A fake Things Cloud account and a command line that reaches it through a replica. */
interface Account {
  readonly cloud: FakeThingsCloud;
  run(...args: string[]): Promise<{ code: number; stdout: string; stderr: string }>;
}

function account(writes: boolean): Account {
  const cloud = new FakeThingsCloud();
  cloud.append({
    Area1: create("Area3", { tt: "Home", ix: 0 }),
    Tag1: create("Tag4", { tt: "Errand", ix: 0 }),
    Proj1: task({ tp: 1, tt: "Garden", ar: ["Area1"] }),
    Todo1: task({ tt: "Buy seeds", pr: ["Proj1"], sr: 1797465600, tir: 1797465600 }),
    Todo2: task({ tt: "Call plumber", st: 0, ix: 1000, tg: ["Tag1"] }),
  });
  const db = new NodeSqlDatabase(":memory:");
  const client = new ThingsCloudClient({ fetch: cloud.fetch, appInstanceId: "test" });
  const clock = { now: () => now };
  const sync = coalesceRuns(() =>
    syncReplica({
      db,
      client,
      credentials: () => ({ email: cloud.email, password: cloud.password }),
      clock,
    }),
  );
  let serial = 0;
  const createIdentifier = (): string => {
    serial += 1;
    const bytes = new Uint8Array(16).fill(7);
    bytes[15] = serial;
    return encodeBase58(bytes);
  };
  return {
    cloud,
    run: async (...args) => {
      let stdout = "";
      let stderr = "";
      const env: Environment = {
        stdout: (text) => {
          stdout += text;
        },
        stderr: (text) => {
          stderr += text;
        },
        open: (selection) => ({
          backend: new CloudBackend({
            db,
            clock,
            calendar: new Calendar("UTC"),
            sync,
            writes: writes || selection.writeMode === "preview" ? client : undefined,
            writeMode: selection.writeMode,
            createIdentifier,
          }),
          [Symbol.dispose]: () => undefined,
        }),
        serve: () => Promise.resolve(),
        host: fakeHost(),
      };
      const code = await runCli([...args, "--backend", "cloud"], env);
      return { code, stdout, stderr };
    },
  };
}

describe("the command line on the cloud backend", () => {
  it("lists from the replica it syncs first", async () => {
    const ran = await account(false).run("inbox");
    expect(ran.code).toBe(0);
    expect(ran.stdout).toContain("Call plumber | #Errand");
  });

  it("shows the commit a dry run would send, and sends nothing, without needing writes on", async () => {
    const a = account(false);
    const ran = await a.run("schedule", "Call plumber", "someday", "--dry-run");
    expect(ran.code).toBe(0);
    const commit: unknown = JSON.parse(ran.stdout);
    expect(commit).toEqual({ Todo2: { t: 1, e: "Task7", p: { st: 2, md: now / 1000 } } });
    expect(a.cloud.received).toEqual([]);
  });

  it("says a dry run would send nothing when the item is already as asked", async () => {
    const a = account(false);
    const ran = await a.run("edit", "Buy seeds", "--title", "Buy seeds", "--dry-run");
    expect(ran.code).toBe(0);
    expect(ran.stderr).toBe(
      "nothing to change: the item is already as requested, so nothing was sent\n",
    );
    expect(ran.stdout).toMatch(/^edit: \[ \] +Todo1 +Buy seeds /u);
    expect(a.cloud.received).toEqual([]);
  });

  it("commits a write and prints the item as it reads back", async () => {
    const a = account(true);
    const ran = await a.run("add", "Rake leaves", "--project", "Garden", "--tags", "errand");
    expect(ran).toMatchObject({ code: 0, stderr: "" });
    expect(ran.stdout).toMatch(/^add: \[ \] {6}\S+ {2}Rake leaves \| @Garden \| #Errand\n$/u);
    expect(a.cloud.received).toHaveLength(1);
    const done = await a.run("done", "Rake leaves", "--json");
    const result: unknown = JSON.parse(done.stdout);
    expect(isRecord(result) ? result["item"] : undefined).toMatchObject({ status: "completed" });
  });

  it("sends without reading back when asked", async () => {
    const a = account(true);
    const ran = await a.run("edit", "Buy seeds", "--title", "Buy bulbs", "--no-verify");
    expect(ran).toEqual({
      code: 0,
      stdout: "edit: committed to Things Cloud (not yet confirmed)\n",
      stderr: "verification skipped\n",
    });
  });

  it("refuses writes until they are turned on, and moves to the Inbox", async () => {
    const a = account(false);
    expect(await a.run("done", "Buy seeds")).toEqual({
      code: 1,
      stdout: "",
      stderr: "Error: writes through Things Cloud are off; set THINGS_WRITES=1 to turn them on\n",
    });
    const inbox = await account(true).run("move", "Buy seeds", "--to", "Inbox");
    expect(inbox.stderr).toBe(
      "Error: moving items to the Inbox is not supported; use the Things app\n",
    );
    expect(a.cloud.received).toEqual([]);
  });
});
