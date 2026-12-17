import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { NodeSqlDatabase } from "../../runtime/node/sqlite.ts";
import { parseItemsPage } from "../cloud/wire.ts";
import { packDay, packTime } from "../replica/codecs.ts";
import { ensureReplicaSchema } from "../replica/schema.ts";
import type { SqlRow } from "../sql.ts";
import { create, delta, fullText, modify, remove } from "../testing/fake-cloud.ts";
import type { WireCommit } from "../testing/fake-cloud.ts";
import { foldPage } from "./fold.ts";
import type { FoldReport } from "./fold.ts";

let db: NodeSqlDatabase;
let nextIndex = 0;

beforeEach(() => {
  db = new NodeSqlDatabase(":memory:");
  ensureReplicaSchema(db);
  nextIndex = 0;
});

afterEach(() => {
  db.close();
});

function fold(...commits: WireCommit[]): FoldReport {
  const page = parseItemsPage({
    items: commits,
    "current-item-index": commits.length,
    schema: 301,
  });
  const report = db.transaction(() => foldPage(db, page.commits, nextIndex));
  nextIndex += commits.length;
  return report;
}

function task(id: string): SqlRow | undefined {
  return db.exec("SELECT * FROM TMTask WHERE uuid = ?", id)[0];
}

function tagsOf(id: string): string[] {
  return db
    .exec("SELECT tags FROM TMTaskTag WHERE tasks = ? ORDER BY tags", id)
    .map((row) => String(row["tags"]));
}

const day = (y: number, m: number, d: number): number => Date.UTC(y, m - 1, d) / 1000;

describe("foldPage", () => {
  it("creates a task with every mapped property converted to the app's form", () => {
    const report = fold({
      T1: create("Task7", {
        tt: "Write RFC",
        nt: fullText("Draft – v1"),
        tp: 0,
        ss: 3,
        sp: 1_743_523_200.25,
        st: 1,
        sr: day(2025, 4, 1),
        tir: day(2025, 4, 1),
        dd: day(2025, 4, 3),
        dds: null,
        do: 0,
        tr: false,
        ix: -12,
        ti: 4,
        cd: 1_743_500_000.123456,
        md: 1_743_510_000.5,
        ar: ["A1"],
        pr: [],
        agr: ["H1"],
        rt: [],
        rr: null,
        icsd: null,
        icp: false,
        icc: 0,
        acrd: null,
        rp: null,
        sb: 1,
        ato: 12 * 3600 + 32 * 60,
        lai: null,
        lt: true,
        tg: ["G1", "G2"],
        xx: { _t: "oo", sn: {} },
      }),
    });
    expect(report).toEqual({ commits: 1, changes: 1, ignored: 0, issues: [] });
    expect(task("T1")).toMatchObject({
      title: "Write RFC",
      notes: "Draft – v1",
      type: 0,
      status: 3,
      stopDate: 1_743_523_200.25,
      start: 1,
      startDate: packDay(day(2025, 4, 1)),
      todayIndexReferenceDate: packDay(day(2025, 4, 1)),
      deadline: packDay(day(2025, 4, 3)),
      deadlineSuppressionDate: null,
      t2_deadlineOffset: 0,
      trashed: 0,
      index: -12,
      todayIndex: 4,
      creationDate: 1_743_500_000.123456,
      userModificationDate: 1_743_510_000.5,
      area: "A1",
      project: null,
      heading: "H1",
      rt1_repeatingTemplate: null,
      startBucket: 1,
      reminderTime: packTime(12 * 3600 + 32 * 60),
      leavesTombstone: 1,
    });
    expect(tagsOf("T1")).toEqual(["G1", "G2"]);
  });

  it("applies a modify to the columns it carries and nothing else", () => {
    fold({ T1: create("Task6", { tt: "Old", ss: 0, st: 0, tg: ["G1"] }) });
    fold({ T1: modify("Task6", { tt: "New", sr: day(2025, 5, 1) }) });
    expect(task("T1")).toMatchObject({
      title: "New",
      status: 0,
      start: 0,
      startDate: packDay(day(2025, 5, 1)),
    });
    expect(tagsOf("T1")).toEqual(["G1"]);
    fold({ T1: modify("Task7", { tg: [] }) });
    expect(tagsOf("T1")).toEqual([]);
  });

  it("collapses successive changes to one object into a single row write", () => {
    const before = db.rowsWritten;
    fold(
      { C1: create("ChecklistItem3", { tt: "one", ss: 0, ix: 0, ts: ["T1"] }) },
      { C1: modify("ChecklistItem3", { tt: "two" }) },
      { C1: modify("ChecklistItem3", { ss: 3, sp: 10.5 }) },
    );
    expect(db.rowsWritten - before).toBe(1);
    expect(db.exec("SELECT title, status, stopDate, task FROM TMChecklistItem")).toEqual([
      { title: "two", status: 3, stopDate: 10.5, task: "T1" },
    ]);
  });

  it("records a modify of an object it does not have and never invents the row", () => {
    const report = fold({ T9: modify("Task7", { tt: "ghost" }) });
    expect(report.issues).toEqual([
      { commitIndex: 0, object: "T9", problem: "modify of an object the replica does not have" },
    ]);
    expect(task("T9")).toBeUndefined();
  });

  it("deletes an object with its tag links, by delete or by tombstone", () => {
    fold(
      { T1: create("Task7", { tt: "a", tg: ["G1"] }), T2: create("Task7", { tt: "b" }) },
      {
        A1: create("Area3", { tt: "Home", tg: ["G1"] }),
        C1: create("ChecklistItem3", { tt: "c", ts: ["T2"] }),
      },
    );
    fold(
      { T1: remove("Task7") },
      { X1: create("Tombstone2", { dloid: "A1", dld: 1 }) },
      { X2: create("Tombstone", { dloid: "C1" }) },
    );
    expect(task("T1")).toBeUndefined();
    expect(tagsOf("T1")).toEqual([]);
    expect(db.exec("SELECT * FROM TMArea")).toEqual([]);
    expect(db.exec("SELECT * FROM TMAreaTag")).toEqual([]);
    expect(db.exec("SELECT * FROM TMChecklistItem")).toEqual([]);
    expect(task("T2")).toBeDefined();
  });

  it("refuses to modify an object deleted earlier in the same page", () => {
    fold({ T1: create("Task7", { tt: "a" }) });
    const report = fold({ T1: remove("Task7") }, { T1: modify("Task7", { tt: "b" }) });
    expect(report.issues.map((issue) => issue.problem)).toEqual([
      "modify of an object deleted earlier in the page",
    ]);
    expect(task("T1")).toBeUndefined();
  });

  it("replaces a row outright when an object is created again", () => {
    fold({ T1: create("Task7", { tt: "a", dd: day(2025, 1, 1) }) });
    fold({ T1: create("Task7", { tt: "b" }) });
    expect(task("T1")).toMatchObject({ title: "b", deadline: null });
  });

  it("applies note deltas to the text of the same page and of earlier pages", () => {
    fold(
      { T1: create("Task7", { tt: "n", nt: fullText("café todo") }) },
      { T1: modify("Task7", { nt: delta(5, 0, "!") }) },
    );
    expect(task("T1")?.["notes"]).toBe("café! todo");
    fold({ T1: modify("Task7", { nt: delta(0, 5, "Thé") }) });
    expect(task("T1")?.["notes"]).toBe("Thé! todo");
  });

  it("keeps the stored note and records an issue when a delta cannot apply", () => {
    fold({ T1: create("Task7", { tt: "n", nt: fullText("café") }) });
    const split = fold({ T1: modify("Task7", { nt: delta(4, 1, "x") }) });
    expect(split.issues.map((issue) => issue.problem)).toEqual([
      "notes: note patch splits a UTF-8 character",
    ]);
    expect(task("T1")?.["notes"]).toBe("café");
    const missing = fold({ T7: modify("Task7", { nt: delta(0, 0, "x") }) });
    expect(missing.issues.map((issue) => issue.problem)).toContain(
      "notes: patch for an object the replica does not have",
    );
  });

  it("records properties of the wrong type and keeps the rest of the change", () => {
    const report = fold({ T1: create("Task7", { tt: "ok", sr: "tomorrow", tg: "G1" }) });
    expect(report.issues.map((issue) => issue.problem)).toEqual([
      "sr: expected a day, got string",
      "tg: expected an identifier list",
    ]);
    expect(task("T1")).toMatchObject({ title: "ok", startDate: null });
  });

  it("leaves kinds the replica does not keep to the raw pages", () => {
    const report = fold({
      S1: create("Settings5", { li: 1 }),
      K1: create("Command", { tp: 1 }),
      F1: create("Future1", { zz: 1 }),
      T1: create("Task3", { tt: "legacy" }),
    });
    expect(report).toMatchObject({ changes: 4, ignored: 3, issues: [] });
    expect(task("T1")).toMatchObject({ title: "legacy" });
  });

  it("gives a repeating template the next start day the app derives from tir, none while paused", () => {
    const rule = {
      fu: 256,
      fa: 1,
      tp: 0,
      of: [{ wd: 3 }],
      sr: day(2026, 12, 16),
      ia: day(2026, 12, 16),
    };
    fold({
      S1: create("Task7", {
        tt: "series",
        rr: rule,
        tir: day(2026, 12, 23),
        icsd: day(2026, 12, 23),
      }),
      T1: create("Task7", { tt: "plain", tir: day(2026, 12, 23) }),
    });
    expect(task("S1")).toMatchObject({ rt1_nextInstanceStartDate: packDay(day(2026, 12, 23)) });
    expect(task("T1")).toMatchObject({ rt1_nextInstanceStartDate: null });
    fold({ S1: modify("Task7", { icp: true }) });
    expect(task("S1")).toMatchObject({ rt1_nextInstanceStartDate: null });
    fold({ S1: modify("Task7", { icp: false }) });
    expect(task("S1")).toMatchObject({ rt1_nextInstanceStartDate: packDay(day(2026, 12, 23)) });
    fold({ S1: modify("Task7", { tir: null }) });
    expect(task("S1")).toMatchObject({ rt1_nextInstanceStartDate: null });
  });

  it("accepts the UUID-shaped identifiers of old histories", () => {
    const heading = "ACTIONGROUP-11111111-2222-4333-8444-555555555555";
    const todo = "3C6BBD49-8D11-4FFF-8B0E-B8F33FA9C00A";
    fold({
      [heading]: create("Task3", { tt: "Heading", tp: 2, st: 1 }),
      [todo]: create("Task3", { tt: "Child", tp: 0, st: 1, agr: [heading] }),
    });
    expect(task(todo)).toMatchObject({ heading });
  });
});
