import { runInDurableObject } from "cloudflare:test";
import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { ThingsCloudClient } from "../../core/cloud/client.ts";
import { ensureReplicaSchema } from "../../core/replica/schema.ts";
import { readSyncState } from "../../core/sync/store.ts";
import { syncReplica } from "../../core/sync/sync.ts";
import { create, delta, FakeThingsCloud, fullText, modify } from "../../core/testing/fake-cloud.ts";
import type { ThingsAccount } from "./account.ts";
import { DurableObjectSqlDatabase } from "./sql.ts";

function cloudWithHistory(): FakeThingsCloud {
  const cloud = new FakeThingsCloud();
  cloud.append(
    {
      T1: create("Task7", { tt: "Plan", nt: fullText("naïve"), tg: ["G1"] }),
      G1: create("Tag4", { tt: "Home" }),
    },
    { T1: modify("Task7", { nt: delta(6, 0, " ✓") }) },
    { C1: create("ChecklistItem3", { tt: "step", ts: ["T1"] }) },
  );
  return cloud;
}

describe("the replica in a Durable Object", () => {
  it("syncs through Durable Object storage with the same result as on Node", async () => {
    const stub = exports.ThingsAccount.getByName("sync");
    await runInDurableObject(stub, async (_instance: ThingsAccount, state) => {
      const cloud = cloudWithHistory();
      const db = new DurableObjectSqlDatabase(state.storage);
      const report = await syncReplica({
        db,
        client: new ThingsCloudClient({ fetch: cloud.fetch, appInstanceId: "test" }),
        credentials: () => ({ email: cloud.email, password: cloud.password }),
        clock: { now: () => 0 },
      });
      expect(report).toMatchObject({ done: true, commits: 3, issues: 0 });
      expect(db.exec("SELECT title, notes FROM TMTask")).toEqual([
        { title: "Plan", notes: "naïve ✓" },
      ]);
      expect(db.exec("SELECT tasks, tags FROM TMTaskTag")).toEqual([{ tasks: "T1", tags: "G1" }]);
      expect(db.exec("SELECT task FROM TMChecklistItem")).toEqual([{ task: "T1" }]);
      expect(readSyncState(db)).toMatchObject({ nextIndex: 3, foldedIndex: 3, headIndex: 3 });
    });
  });

  it("keeps the replica when the object starts again, and empties one of another shape", async () => {
    const stub = exports.ThingsAccount.getByName("restart");
    await runInDurableObject(stub, async (_instance: ThingsAccount, state) => {
      const cloud = cloudWithHistory();
      const db = new DurableObjectSqlDatabase(state.storage);
      const deps = {
        db,
        client: new ThingsCloudClient({ fetch: cloud.fetch, appInstanceId: "test" }),
        credentials: () => ({ email: cloud.email, password: cloud.password }),
        clock: { now: () => 0 },
      };
      await syncReplica(deps);
      ensureReplicaSchema(db);
      expect(readSyncState(db)).toMatchObject({ nextIndex: 3, foldedIndex: 3 });
      expect(db.exec("SELECT title FROM TMTask")).toEqual([{ title: "Plan" }]);
      db.exec("ALTER TABLE sync_state DROP COLUMN account_digest");
      ensureReplicaSchema(db);
      expect(readSyncState(db)).toBeUndefined();
      expect(db.exec("SELECT title FROM TMTask")).toEqual([]);
      expect(await syncReplica(deps)).toMatchObject({ done: true, commits: 3 });
      expect(db.exec("SELECT title FROM TMTask")).toEqual([{ title: "Plan" }]);
    });
  });

  it("rolls a failed page back completely", async () => {
    const stub = exports.ThingsAccount.getByName("rollback");
    await runInDurableObject(stub, async (_instance: ThingsAccount, state) => {
      const cloud = cloudWithHistory();
      cloud.pageSize = 1;
      const db = new DurableObjectSqlDatabase(state.storage);
      const deps = {
        db,
        client: new ThingsCloudClient({ fetch: cloud.fetch, appInstanceId: "test" }),
        credentials: () => ({ email: cloud.email, password: cloud.password }),
        clock: { now: () => 0 },
      };
      await syncReplica(deps, { maxPages: 1 });
      const broken = {
        ...deps,
        db: {
          exec: db.exec.bind(db),
          transaction: <T>(body: () => T): T =>
            db.transaction(() => {
              body();
              throw new Error("injected fault");
            }),
        },
      };
      await expect(syncReplica(broken, { maxPages: 1 })).rejects.toThrow("injected fault");
      expect(readSyncState(db)).toMatchObject({ nextIndex: 1, foldedIndex: 1 });
      expect(db.exec("SELECT notes FROM TMTask")).toEqual([{ notes: "naïve" }]);
      await syncReplica(deps);
      expect(db.exec("SELECT notes FROM TMTask")).toEqual([{ notes: "naïve ✓" }]);
    });
  });
});
