import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { describe, expect, it } from "vitest";
import { NodeSqlDatabase } from "../runtime/node/sqlite.ts";
import { CloudBackend, coalesceRuns, ReplicaNotReadyError } from "./cloud-backend.ts";
import { ThingsCloudClient } from "./cloud/client.ts";
import { Calendar } from "./readmodel/calendar.ts";
import { create, FakeThingsCloud } from "./testing/fake-cloud.ts";
import { createServer } from "./tools/server.ts";
import { syncReplica } from "./sync/sync.ts";

function todo(title: string): ReturnType<typeof create> {
  return create("Task6", { tt: title, tp: 0, ss: 0, st: 0, tr: false, ix: 0, cd: 1, md: 1 });
}

function cloudBackend(cloud: FakeThingsCloud, maxPages?: number): CloudBackend {
  const db = new NodeSqlDatabase(":memory:");
  const client = new ThingsCloudClient({ fetch: cloud.fetch, appInstanceId: "test" });
  const clock = { now: () => Date.parse("2026-12-17T12:00:00Z") };
  const sync = coalesceRuns(() =>
    syncReplica(
      { db, client, credentials: () => ({ email: cloud.email, password: cloud.password }), clock },
      maxPages === undefined ? {} : { maxPages },
    ),
  );
  return new CloudBackend({ db, clock, calendar: new Calendar("UTC"), sync });
}

async function call(
  backend: CloudBackend,
  name: string,
  args: Record<string, unknown>,
): Promise<unknown> {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await createServer(backend, { version: "test" }).connect(serverTransport);
  const client = new Client({ name: "test", version: "0" });
  await client.connect(clientTransport);
  const answer = await client.callTool({ name, arguments: args });
  await client.close();
  return answer.structuredContent;
}

describe("the cloud backend", () => {
  it("syncs before a read, so the read sees the latest change", async () => {
    const cloud = new FakeThingsCloud();
    cloud.append({ T1: todo("First") });
    const backend = cloudBackend(cloud);
    expect(await call(backend, "list_todos", { view: "inbox" })).toMatchObject({ total: 1 });
    cloud.append({ T2: todo("Second") });
    expect(await call(backend, "list_todos", { view: "inbox" })).toMatchObject({ total: 2 });
  });

  it("refuses reads until the first sync reaches the head of the history", async () => {
    const cloud = new FakeThingsCloud();
    cloud.pageSize = 1;
    cloud.append({ T1: todo("One") }, { T2: todo("Two") }, { T3: todo("Three") });
    const backend = cloudBackend(cloud, 1);
    await expect(backend.prepare()).rejects.toThrow(ReplicaNotReadyError);
    expect(await call(backend, "list_todos", { view: "inbox" })).toEqual({
      success: false,
      error: {
        code: "execution_failed",
        message: "the replica is still syncing from Things Cloud (2 of 3 changes)",
        hint: "reads wait for the replica to catch up with Things Cloud; retry shortly",
      },
      items: [],
      total: 0,
      page: 1,
      pages: 1,
    });
    await backend.prepare();
    expect(await call(backend, "get", { id: "Three" })).toMatchObject({ success: true });
  });

  it("answers open with the link, since there is no app next to the replica", async () => {
    const cloud = new FakeThingsCloud();
    cloud.append({ T1: todo("Plan") });
    const backend = cloudBackend(cloud);
    expect(await call(backend, "open", { target: "Plan" })).toMatchObject({
      success: true,
      verified: false,
      opened: false,
      url: "things:///show?id=T1",
      message: "Plan",
    });
  });
});

describe("coalesceRuns", () => {
  it("shares a running step among concurrent callers, then runs afresh", async () => {
    let runs = 0;
    const step = coalesceRuns(async () => {
      runs += 1;
      await Promise.resolve();
      return runs;
    });
    expect(await Promise.all([step(), step(), step()])).toEqual([1, 1, 1]);
    expect(await step()).toBe(2);
  });

  it("makes a call that arrives mid-run wait for a run that starts after it", async () => {
    const order: string[] = [];
    let release: (() => void) | undefined;
    let runs = 0;
    const step = coalesceRuns(async () => {
      runs += 1;
      const run = runs;
      order.push(`start ${run}`);
      if (run === 1) {
        await new Promise<void>((resolve) => {
          release = resolve;
        });
      }
      order.push(`end ${run}`);
      return run;
    });
    const first = step();
    await Promise.resolve();
    const late = [step(), step()];
    release?.();
    expect(await first).toBe(1);
    expect(await Promise.all(late)).toEqual([2, 2]);
    expect(order).toEqual(["start 1", "end 1", "start 2", "end 2"]);
  });

  it("lets the next call retry after a failure", async () => {
    let runs = 0;
    const step = coalesceRuns(() => {
      runs += 1;
      return runs === 1 ? Promise.reject(new Error("offline")) : Promise.resolve(runs);
    });
    await expect(step()).rejects.toThrow("offline");
    expect(await step()).toBe(2);
  });
});
