import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { describe, expect, it } from "vitest";
import { NodeSqlDatabase } from "../../runtime/node/sqlite.ts";
import { CloudBackend, coalesceRuns } from "../cloud-backend.ts";
import { ThingsCloudClient } from "../cloud/client.ts";
import { encodeBase58, isCanonicalIdentifier } from "../cloud/identifier.ts";
import type { CommitBody, WireChange } from "../cloud/wire.ts";
import { Calendar } from "../readmodel/calendar.ts";
import { syncReplica } from "../sync/sync.ts";
import { create, FakeThingsCloud, fullText, modify } from "../testing/fake-cloud.ts";
import { createServer } from "../tools/server.ts";
import { wireDay, wireNote } from "./shapes.ts";

const now = Date.parse("2026-12-17T12:00:00Z");
const stamp = now / 1000;
const today = wireDay("2026-12-17");

function task(p: Record<string, unknown>): WireChange {
  return create("Task7", {
    tp: 0,
    ss: 0,
    st: 1,
    tr: false,
    ix: 0,
    cd: 1,
    md: 1,
    nt: fullText(""),
    ...p,
  });
}

const seed: CommitBody = {
  Area1: create("Area3", { tt: "Home", ix: 0 }),
  Tag1: create("Tag4", { tt: "Errand", ix: 0 }),
  Tag2: create("Tag4", { tt: "Urgent", ix: 1000 }),
  Proj1: task({ tp: 1, tt: "Garden", ar: ["Area1"] }),
  Head1: task({ tp: 2, tt: "Spring", pr: ["Proj1"] }),
  Todo1: task({ tt: "Buy seeds", agr: ["Head1"], nt: fullText("Organic") }),
  Line1: create("ChecklistItem3", { tt: "Tomatoes", ix: 0, ss: 0, ts: ["Todo1"], cd: 1 }),
  Line2: create("ChecklistItem3", { tt: "Basil", ix: 1000, ss: 0, ts: ["Todo1"], cd: 1 }),
  Todo2: task({ tt: "Call plumber", st: 0, ix: 4000, tg: ["Tag1"] }),
  Todo3: task({ tt: "Water plants", ar: ["Area1"] }),
  Rule1: task({ tt: "Daily stretch", rr: { tp: 0, fu: 16, fa: 1 } }),
  Todo4: task({ tt: "Daily stretch", rt: ["Rule1"], sr: today, tir: today }),
  Proj2: task({ tp: 1, tt: "Done project", ss: 3, sp: 5 }),
  Proj3: task({ tp: 1, tt: "Busy project", ix: -1000 }),
  Todo5: task({ tt: "Open work", pr: ["Proj3"] }),
  Proj4: task({ tp: 1, tt: "Wrapped project", ix: -2000 }),
  Head4: task({ tp: 2, tt: "Phase one", pr: ["Proj4"] }),
};

interface World {
  readonly cloud: FakeThingsCloud;
  readonly db: NodeSqlDatabase;
  readonly call: (name: string, args: Record<string, unknown>) => Promise<Record<string, unknown>>;
  readonly tools: () => Promise<string[]>;
  readonly described: () => Promise<string>;
  readonly posted: () => CommitBody[];
  readonly last: () => CommitBody;
}

function world(
  options: { writes?: boolean; createIdentifier?: () => string; maxPages?: number } = {},
): World {
  const cloud = new FakeThingsCloud();
  cloud.pageSize = 50;
  cloud.append(seed);
  const db = new NodeSqlDatabase(":memory:");
  const client = new ThingsCloudClient({ fetch: cloud.fetch, appInstanceId: "test" });
  const clock = { now: () => now };
  const sync = coalesceRuns(() =>
    syncReplica(
      {
        db,
        client,
        credentials: () => ({ email: cloud.email, password: cloud.password }),
        clock,
      },
      options.maxPages === undefined ? {} : { maxPages: options.maxPages },
    ),
  );
  let serial = 0;
  // Leading zero bytes in every identifier: the case that broke other clients' encoders.
  const counted = (): string => {
    serial += 1;
    const bytes = new Uint8Array(16);
    bytes[14] = serial >> 8;
    bytes[15] = serial & 0xff;
    return encodeBase58(bytes);
  };
  const backend = new CloudBackend({
    db,
    clock,
    calendar: new Calendar("UTC"),
    sync,
    writes: options.writes === false ? undefined : client,
    createIdentifier: options.createIdentifier ?? counted,
  });
  const connected = async (): Promise<Client> => {
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await createServer(backend, { version: "test" }).connect(serverTransport);
    const mcp = new Client({ name: "test", version: "0" });
    await mcp.connect(clientTransport);
    return mcp;
  };
  const posted = (): CommitBody[] => cloud.received.map((commit) => commit.body);
  return {
    cloud,
    db,
    call: async (name, args) => {
      const mcp = await connected();
      const answer = await mcp.callTool({ name, arguments: args });
      await mcp.close();
      const content = answer.structuredContent;
      return content !== null && typeof content === "object" ? { ...content } : {};
    },
    tools: async () => {
      const mcp = await connected();
      const { tools } = await mcp.listTools();
      await mcp.close();
      return tools.map((tool) => tool.name);
    },
    described: async () => {
      const mcp = await connected();
      const { tools } = await mcp.listTools();
      const text = [
        mcp.getInstructions() ?? "",
        ...tools.map((tool) =>
          [
            tool.description ?? "",
            JSON.stringify(tool.inputSchema),
            JSON.stringify(tool.outputSchema),
          ].join("\n"),
        ),
      ];
      await mcp.close();
      return text.join("\n");
    },
    posted,
    last: () => posted().at(-1) ?? {},
  };
}

function only(commit: CommitBody): WireChange {
  const changes = Object.values(commit);
  expect(changes).toHaveLength(1);
  const [change] = changes;
  if (change === undefined) throw new Error("empty commit");
  return change;
}

describe("cloud writes", () => {
  it("stay off unless the server is started with writes", async () => {
    const tools = await world({ writes: false }).tools();
    expect(tools).not.toContain("add_todo");
    expect(tools).toContain("open");
    expect(await world().tools()).toContain("add_todo");
  });

  it("describe themselves as Things Cloud commits, not the URL scheme", async () => {
    const text = await world().described();
    expect(text).toContain("commits to the account's Things Cloud history");
    expect(text).toContain("tags must already exist (an unknown tag is an error)");
    expect(text).toContain("verified by reading it back from Things Cloud.");
    expect(text).toContain("tag names; each must already exist in Things");
    expect(text).not.toMatch(/URL scheme|ignored by Things|in the database/u);
  });

  it("create a to-do under a heading, with tags and a checklist, in one commit", async () => {
    const w = world();
    const result = await w.call("add_todo", {
      title: "Plant tulips",
      notes: "Before frost",
      when: "today",
      reminder: "08:15",
      tags: ["errand"],
      checklist: ["Dig", "Plant"],
      project: "Garden",
      heading: "Spring",
    });
    expect(result).toMatchObject({
      success: true,
      verified: true,
      item: {
        title: "Plant tulips",
        notes: "Before frost",
        when: "2026-12-17",
        reminder: "08:15",
        project: { title: "Garden" },
        heading: { title: "Spring" },
        tags: ["Errand"],
        checklist: [{ title: "Dig" }, { title: "Plant" }],
      },
    });
    expect(w.cloud.received.at(-1)?.ancestorIndex).toBe(1);
    const changes = Object.entries(w.last());
    expect(changes.map(([id, change]) => [isCanonicalIdentifier(id), change.e, change.t])).toEqual([
      [true, "Task7", 0],
      [true, "ChecklistItem3", 0],
      [true, "ChecklistItem3", 0],
    ]);
    const [todo, dig, plant] = changes.map(([, change]) => change.p);
    expect(todo).toMatchObject({
      st: 1,
      sr: today,
      tir: today,
      sb: 0,
      ato: 8 * 3600 + 15 * 60,
      agr: ["Head1"],
      pr: [],
      ar: [],
      tg: ["Tag1"],
      nt: wireNote("Before frost"),
      cd: stamp,
      md: stamp,
    });
    expect([dig?.["ix"], plant?.["ix"]]).toEqual([0, 1000]);
  });

  it("put a new Inbox to-do after the last one", async () => {
    const w = world();
    await w.call("add_todo", { title: "Buy milk" });
    expect(only(w.last()).p).toMatchObject({ st: 0, ix: 5000, pr: [], ar: [], agr: [] });
  });

  it("refuse an unknown tag before anything is sent", async () => {
    const w = world();
    const result = await w.call("add_todo", { title: "Buy milk", tags: ["Nope"] });
    expect(result).toMatchObject({ success: false, error: { code: "invalid_input" } });
    expect(w.posted()).toEqual([]);
  });

  it("create a project with its to-dos ahead of the other projects", async () => {
    const w = world();
    const result = await w.call("add_project", {
      title: "Kitchen",
      area: "Home",
      when: "someday",
      todos: ["Measure", "Order"],
    });
    expect(result).toMatchObject({ success: true, verified: true, item: { title: "Kitchen" } });
    const [project, measure, order] = Object.values(w.last()).map((change) => change.p);
    expect(project).toMatchObject({ tp: 1, st: 2, sr: null, ar: ["Area1"], ix: -1000 });
    expect(measure).toMatchObject({ tp: 0, st: 1, tt: "Measure", ix: 0 });
    expect(order).toMatchObject({ tp: 0, st: 1, tt: "Order", ix: 1000 });
    expect(measure?.["pr"]).toEqual([Object.keys(w.last())[0]]);
  });

  it("complete and reopen a to-do", async () => {
    const w = world();
    expect(await w.call("complete", { target: "Water plants", status: "completed" })).toMatchObject(
      { success: true, verified: true, item: { status: "completed" } },
    );
    expect(only(w.last()).p).toEqual({ ss: 3, sp: stamp, md: stamp });
    await w.call("complete", { target: "Water plants", status: "incomplete" });
    expect(only(w.last()).p).toEqual({ ss: 0, sp: null, md: stamp });
  });

  it("close a project only once its to-dos are closed, archiving its headings with it", async () => {
    const w = world();
    expect(await w.call("complete", { target: "Busy project", status: "completed" })).toMatchObject(
      { success: false, error: { code: "invalid_input" } },
    );
    expect(w.posted()).toEqual([]);
    expect(
      await w.call("complete", { target: "Wrapped project", status: "canceled" }),
    ).toMatchObject({ success: true, verified: true });
    expect(w.last()).toEqual({
      Head4: { t: 1, e: "Task7", p: { ss: 3, sp: stamp, md: stamp } },
      Proj4: { t: 1, e: "Task7", p: { ss: 2, sp: stamp, md: stamp } },
    });
  });

  it("schedule for This Evening with a reminder", async () => {
    const w = world();
    const result = await w.call("schedule", {
      target: "Call plumber",
      when: "evening",
      reminder: "19:30",
    });
    expect(result).toMatchObject({ success: true, verified: true, item: { evening: true } });
    expect(only(w.last()).p).toEqual({
      st: 1,
      sr: today,
      tir: today,
      sb: 1,
      ato: 19 * 3600 + 30 * 60,
      md: stamp,
    });
  });

  it("schedule a later day as the app does, and someday without dates", async () => {
    const w = world();
    await w.call("schedule", { target: "Call plumber", when: "2026-12-24" });
    const day = wireDay("2026-12-24");
    expect(only(w.last()).p).toEqual({ st: 2, sr: day, tir: day, sb: 0, md: stamp });
    await w.call("schedule", { target: "Call plumber", when: "someday" });
    expect(only(w.last()).p).toEqual({ sr: null, tir: null, md: stamp });
  });

  it("refuse a reminder without a day, and send nothing for a schedule already in place", async () => {
    const w = world();
    expect(
      await w.call("schedule", { target: "Call plumber", when: "someday", reminder: "09:00" }),
    ).toMatchObject({ success: false, error: { code: "invalid_input" } });
    expect(await w.call("schedule", { target: "Water plants", when: "anytime" })).toMatchObject({
      success: true,
      verified: true,
      message: "nothing to change: the item is already as requested, so nothing was sent",
    });
    expect(w.posted()).toEqual([]);
  });

  it("move a to-do out of its heading into an area, and an Inbox to-do into a project", async () => {
    const w = world();
    expect(await w.call("move", { target: "Buy seeds", to: "Home" })).toMatchObject({
      success: true,
      verified: true,
      item: { area: { title: "Home" } },
    });
    expect(only(w.last()).p).toEqual({ ar: ["Area1"], agr: [], ix: 1000, md: stamp });
    await w.call("move", { target: "Call plumber", to: "Garden" });
    expect(only(w.last()).p).toEqual({ pr: ["Proj1"], ix: 0, st: 1, md: stamp });
  });

  it("edit notes as whole text, tags as identifiers, and the deadline with its Today day", async () => {
    const w = world();
    const result = await w.call("edit", {
      target: "Buy seeds",
      prepend_notes: "Urgent: ",
      append_notes: " only",
      add_tags: ["Urgent"],
      deadline: "2026-12-20",
    });
    expect(result).toMatchObject({
      success: true,
      verified: true,
      item: { notes: "Urgent: Organic only", tags: ["Urgent"], deadline: "2026-12-20" },
    });
    expect(only(w.last()).p).toEqual({
      nt: wireNote("Urgent: Organic only"),
      dd: wireDay("2026-12-20"),
      tir: wireDay("2026-12-20"),
      tg: ["Tag2"],
      md: stamp,
    });
  });

  it("replace a checklist by deleting the old lines and creating the new ones", async () => {
    const w = world();
    await w.call("edit", { target: "Buy seeds", checklist: ["Carrots"] });
    const changes = Object.entries(w.last());
    expect(changes.slice(0, 2)).toEqual([
      ["Line1", { t: 2, e: "ChecklistItem3", p: {} }],
      ["Line2", { t: 2, e: "ChecklistItem3", p: {} }],
    ]);
    expect(changes[2]?.[1].p).toMatchObject({ tt: "Carrots", ix: 0, ts: ["Todo1"] });
    expect(changes).toHaveLength(3);
    expect(await w.call("get", { id: "Buy seeds" })).toMatchObject({
      item: { checklist: [{ title: "Carrots" }] },
    });
  });

  it("add checklist lines around the existing ones", async () => {
    const w = world();
    await w.call("edit", {
      target: "Buy seeds",
      prepend_checklist: ["Soil"],
      append_checklist: ["Pots", "Labels"],
    });
    expect(Object.values(w.last()).map((change) => [change.p["tt"], change.p["ix"]])).toEqual([
      ["Soil", -1000],
      ["Pots", 2000],
      ["Labels", 3000],
    ]);
    expect(await w.call("get", { id: "Buy seeds" })).toMatchObject({
      item: {
        checklist: [
          { title: "Soil" },
          { title: "Tomatoes" },
          { title: "Basil" },
          { title: "Pots" },
          { title: "Labels" },
        ],
      },
    });
  });

  it("refuse repeating to-dos, occurrences included", async () => {
    const w = world();
    const result = await w.call("complete", { target: "Todo4", status: "completed" });
    expect(result).toMatchObject({ success: false, error: { code: "invalid_input" } });
    expect(w.posted()).toEqual([]);
  });

  it("send nothing for an edit that changes nothing", async () => {
    const w = world();
    expect(await w.call("edit", { target: "Buy seeds", title: "Buy seeds" })).toMatchObject({
      success: true,
      verified: true,
    });
    expect(await w.call("edit", { target: "Call plumber", tags: ["errand"] })).toMatchObject({
      success: true,
      verified: true,
    });
    expect(w.posted()).toEqual([]);
  });
});

describe("cloud write commits", () => {
  it("sync, render again, and retry once when another device committed first", async () => {
    const w = world();
    w.cloud.beforeCommit = () => {
      w.cloud.beforeCommit = undefined;
      w.cloud.append({ Todo3: modify("Task7", { tt: "Water the plants", md: 2 }) });
    };
    const result = await w.call("edit", { target: "Water plants", notes: "Twice a week" });
    expect(result).toMatchObject({
      success: true,
      verified: true,
      item: { title: "Water the plants", notes: "Twice a week" },
    });
    expect(w.cloud.received.map((commit) => commit.ancestorIndex)).toEqual([1, 2]);
  });

  it("give up after a second conflict", async () => {
    const w = world();
    w.cloud.beforeCommit = () => {
      w.cloud.append({ Todo3: modify("Task7", { md: w.cloud.commits.length }) });
    };
    const result = await w.call("edit", { target: "Water plants", notes: "Twice a week" });
    expect(result).toMatchObject({
      success: false,
      error: {
        code: "execution_failed",
        message: "Things Cloud refused the change twice because the account kept changing",
      },
    });
    expect(w.cloud.received).toHaveLength(2);
  });

  it("find a commit whose answer was lost in the history instead of sending it again", async () => {
    const w = world();
    w.cloud.lostResponses = 1;
    const result = await w.call("add_todo", { title: "Buy milk" });
    expect(result).toMatchObject({ success: true, verified: true, item: { title: "Buy milk" } });
    expect(w.cloud.received).toHaveLength(1);
  });

  it("find a commit that a server error answered in the history instead of sending it again", async () => {
    const w = world();
    w.cloud.brokenAnswers.push(502);
    const result = await w.call("add_todo", { title: "Buy milk" });
    expect(result).toMatchObject({ success: true, verified: true, item: { title: "Buy milk" } });
    expect(w.cloud.received).toHaveLength(1);
  });

  it("say a server error leaves the change open when the replica does not show it", async () => {
    const w = world();
    w.cloud.refusals.push(503);
    expect(await w.call("add_todo", { title: "Buy milk" })).toMatchObject({
      success: false,
      error: {
        code: "execution_failed",
        hint: "the change may still have been made: look for it with get or a list before trying again",
      },
    });
    expect(w.cloud.received).toHaveLength(1);
  });

  it("take a client error as a settled refusal", async () => {
    const w = world();
    w.cloud.refusals.push(400);
    expect(await w.call("add_todo", { title: "Buy milk" })).toMatchObject({
      success: false,
      error: {
        code: "execution_failed",
        message: "Things Cloud answered HTTP 400 to POST /history/{key}/commit",
        hint: "the change did not reach Things Cloud; retry shortly",
      },
    });
    expect(w.cloud.requests.filter((request) => request.startsWith("GET"))).toHaveLength(2);
  });

  it("report a commit that another device changed right after", async () => {
    const w = world();
    w.cloud.afterCommit = () => {
      w.cloud.afterCommit = undefined;
      w.cloud.append({ Todo3: modify("Task7", { tt: "Water nothing", md: 9 }) });
    };
    const result = await w.call("edit", { target: "Water plants", title: "Water everything" });
    expect(result).toMatchObject({
      success: true,
      verified: false,
      item: { title: "Water nothing" },
      message:
        "committed to Things Cloud, but it reads back differently (title, userModificationDate); another device may have changed the item at the same moment",
    });
  });

  it("say a lost answer leaves the change open when the replica does not show it", async () => {
    const w = world();
    w.cloud.lostResponses = 1;
    w.cloud.afterCommit = () => {
      w.cloud.afterCommit = undefined;
      w.cloud.append({ Todo3: modify("Task7", { tt: "Water nothing", md: 9 }) });
    };
    expect(
      await w.call("edit", { target: "Water plants", title: "Water everything" }),
    ).toMatchObject({
      success: false,
      error: {
        code: "execution_failed",
        hint: "the change may still have been made: look for it with get or a list before trying again",
      },
    });
    expect(w.cloud.received).toHaveLength(1);
  });

  it("refuse an item whose history the replica could not apply, and to-dos of a trashed project", async () => {
    const w = world();
    await w.call("get", { id: "Todo2" });
    w.db.exec(
      "INSERT INTO sync_issues (commit_index, object, problem) VALUES (1, 'Todo2', 'notes: does not apply')",
    );
    expect(await w.call("edit", { target: "Todo2", append_notes: "more" })).toMatchObject({
      success: false,
      error: {
        code: "execution_failed",
        hint: "change this item in the Things app; other items can still be written",
      },
    });
    w.cloud.append({ Proj3: modify("Task7", { tr: true, md: 9 }) });
    expect(await w.call("complete", { target: "Todo5", status: "completed" })).toMatchObject({
      success: false,
      error: {
        code: "invalid_input",
        message: '"Open work" is in a project in the Trash; change it in the Things app',
      },
    });
    expect(w.posted()).toEqual([]);
  });

  it("check a destination again when a conflict shows it gone", async () => {
    const w = world();
    w.cloud.beforeCommit = () => {
      w.cloud.beforeCommit = undefined;
      w.cloud.append({ Proj1: modify("Task7", { tr: true, md: 9 }) });
    };
    expect(await w.call("add_todo", { title: "Rake leaves", project: "Garden" })).toMatchObject({
      success: false,
      error: { code: "invalid_input" },
    });
    expect(w.cloud.received).toHaveLength(1);
    expect(w.cloud.commits).toHaveLength(2);
  });

  it("refuse text that is not valid Unicode and days the app reads as markers", async () => {
    const w = world();
    expect(await w.call("add_todo", { title: "broken \ud800 title" })).toMatchObject({
      success: false,
      error: { code: "invalid_input" },
    });
    expect(await w.call("edit", { target: "Water plants", deadline: "4001-01-01" })).toMatchObject({
      success: false,
      error: { code: "invalid_input" },
    });
    expect(w.posted()).toEqual([]);
  });

  it("refuse to write once the history's schema is newer than the validated one", async () => {
    const w = world();
    w.cloud.schema = 302;
    const result = await w.call("add_todo", { title: "Buy milk" });
    expect(result).toMatchObject({
      success: false,
      error: {
        code: "execution_failed",
        hint: "reads keep working; writes resume once things3 is validated against the new schema",
      },
    });
    expect(w.posted()).toEqual([]);
  });

  it("refuse to write while the replica trails the history, since a check would read stale rows", async () => {
    const w = world({ maxPages: 1 });
    w.cloud.pageSize = 1;
    expect(await w.call("list_areas", {})).toMatchObject({ success: true });
    for (let n = 0; n < 4; n += 1) {
      w.cloud.append({ Todo3: modify("Task7", { md: 10 + n }) });
    }
    const result = await w.call("complete", { target: "Water plants", status: "completed" });
    expect(result).toMatchObject({
      success: false,
      error: {
        code: "execution_failed",
        message: "the replica holds 3 of the 5 changes in the Things Cloud history",
        hint: "retry in a moment: every call continues the sync",
      },
    });
    expect(w.posted()).toEqual([]);
  });

  it("never send an identifier that is not canonical Base58", async () => {
    const w = world({ createIdentifier: () => "1111111111111111111111" });
    const result = await w.call("add_todo", { title: "Buy milk" });
    expect(result).toMatchObject({ success: false, error: { code: "execution_failed" } });
    expect(w.posted()).toEqual([]);
  });

  it("write one call at a time, each on top of the one before", async () => {
    const w = world();
    const results = await Promise.all([
      w.call("add_todo", { title: "First" }),
      w.call("add_todo", { title: "Second" }),
    ]);
    expect(results.map((result) => result["verified"])).toEqual([true, true]);
    expect(w.cloud.received.map((commit) => commit.ancestorIndex)).toEqual([1, 2]);
    expect(Object.values(w.last())[0]?.p["ix"]).toBe(6000);
  });
});
