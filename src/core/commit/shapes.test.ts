import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { isRecord } from "../json.ts";
import {
  modifyTask,
  createChecklistItem,
  createTask,
  deleteChecklistItem,
  validatedWrites,
  wireDay,
  wireNote,
} from "./shapes.ts";

// Each builder is checked against what the Mac app wrote to the disposable account (RFC 021, section 2).
const tapes = new URL("../../../testdata/tapes/", import.meta.url);

interface Captured {
  readonly id: string;
  readonly t: number;
  readonly e: string;
  readonly p: Record<string, unknown>;
}

function captures(): Captured[] {
  return readdirSync(tapes)
    .filter((name) => /^items-\d+\.json$/u.test(name))
    .flatMap((name) => {
      const raw: unknown = JSON.parse(readFileSync(new URL(name, tapes), "utf8"));
      const commits = isRecord(raw) && Array.isArray(raw["items"]) ? raw["items"] : [];
      return commits.flatMap((commit: unknown) =>
        isRecord(commit)
          ? Object.entries(commit).flatMap(([id, change]) =>
              isRecord(change) &&
              typeof change["t"] === "number" &&
              typeof change["e"] === "string" &&
              isRecord(change["p"])
                ? [{ id, t: change["t"], e: change["e"], p: change["p"] }]
                : [],
            )
          : [],
      );
    });
}

function created(title: string): Captured {
  const found = captures().find((change) => change.t === 0 && change.p["tt"] === title);
  if (found === undefined) throw new Error(`no capture creates ${title}`);
  return found;
}

function typeOf(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  return typeof value;
}

function without(p: Readonly<Record<string, unknown>>, ...keys: string[]): Record<string, unknown> {
  return Object.fromEntries(Object.entries(p).filter(([key]) => !keys.includes(key)));
}

const now = 1797435445.5;
const today = "2026-12-16";

describe("create shapes", () => {
  it("write a task with the app's complete property set, in its order", () => {
    const native = created("Spike today");
    const built = createTask({
      type: 0,
      title: "Spike today",
      notes: "Short",
      start: 1,
      startDay: wireDay(today),
      evening: false,
      deadline: null,
      reminder: null,
      tags: [],
      index: 0,
      now,
    });
    expect(built.e).toBe(native.e);
    expect(built.t).toBe(0);
    expect(Object.keys(built.p)).toEqual(Object.keys(native.p));
    expect(without(built.p, "cd", "md")).toEqual(without(native.p, "cd", "md"));
    expect(typeof built.p["md"]).toBe(typeOf(native.p["md"]));
  });

  it("match every native create of a task in key set and value types", () => {
    const tasks = captures().filter(
      (change) => change.t === 0 && change.e === validatedWrites.task,
    );
    expect(tasks.length).toBeGreaterThan(10);
    const built = createTask({
      type: 0,
      title: "x",
      notes: "",
      start: 0,
      startDay: null,
      evening: false,
      deadline: null,
      reminder: null,
      tags: [],
      index: 0,
      now,
    });
    for (const native of tasks) {
      expect(Object.keys(built.p).toSorted()).toEqual(Object.keys(native.p).toSorted());
      const clashes = Object.entries(native.p).filter(([key, value]) => {
        const ours = built.p[key];
        return value !== null && ours !== null && typeOf(ours) !== typeOf(value);
      });
      expect(clashes).toEqual([]);
    }
  });

  it("place a to-do under a heading by the heading alone, with its tags", () => {
    const native = created("Alpha under heading");
    const built = createTask({
      type: 0,
      title: "Alpha under heading",
      notes: "",
      start: 1,
      startDay: wireDay(today),
      evening: false,
      deadline: null,
      reminder: null,
      heading: "LhFiecxNdK4mqCSvVt4mFo",
      tags: ["H96sVJwE7VJveAnv7itmux", "XdDBCjmEXEhjZy9A2wFFKP"],
      index: 0,
      now,
    });
    expect(without(built.p, "cd", "md", "ti")).toEqual(without(native.p, "cd", "md", "ti"));
  });

  it("set the evening bucket, a reminder, a deadline, and the day it enters Today", () => {
    const evening = created("Spike evening");
    expect(
      without(
        createTask({
          type: 0,
          title: "Spike evening",
          notes: "",
          start: 1,
          startDay: wireDay(today),
          evening: true,
          deadline: null,
          reminder: null,
          tags: [],
          index: 1000,
          now,
        }).p,
        "cd",
        "md",
        "ti",
      ),
    ).toEqual(without(evening.p, "cd", "md", "ti"));
    const reminder = created("Spike reminder");
    expect(
      without(
        createTask({
          type: 0,
          title: "Spike reminder",
          notes: "",
          start: 2,
          startDay: wireDay("2026-12-20"),
          evening: false,
          deadline: wireDay("2026-12-22"),
          reminder: 9 * 3600 + 30 * 60,
          tags: [],
          index: 0,
          now,
        }).p,
        "cd",
        "md",
      ),
    ).toEqual(without(reminder.p, "cd", "md"));
    const deadlineOnly = created("Spike deadline only");
    expect(
      without(
        createTask({
          type: 0,
          title: "Spike deadline only",
          notes: "",
          start: 0,
          startDay: null,
          evening: false,
          deadline: wireDay("2026-12-18"),
          reminder: null,
          tags: [],
          index: 1000,
          now,
        }).p,
        "cd",
        "md",
      ),
    ).toEqual(without(deadlineOnly.p, "cd", "md"));
  });

  it("write a project with notes checksummed over their UTF-8 bytes", () => {
    const native = created("Spike Alpha");
    const built = createTask({
      type: 1,
      title: "Spike Alpha",
      notes: "Project notes: café ☕ 日本語",
      start: 1,
      startDay: null,
      evening: false,
      deadline: wireDay("2026-12-31"),
      reminder: null,
      tags: ["Qt2AY87x2QDdowSn9HKTt1"],
      index: -1000,
      now,
    });
    expect(without(built.p, "cd", "md")).toEqual(without(native.p, "cd", "md"));
    expect(wireNote("First line\nSecond line – naïve 😀")).toEqual(created("Alpha first").p["nt"]);
  });

  it("write a checklist item as the app does", () => {
    const native = created("Step one");
    const built = createChecklistItem({
      title: "Step one",
      task: "AedUMkybth5jwiLpsfsk4b",
      index: 0,
      now,
    });
    expect(built.e).toBe(native.e);
    expect(Object.keys(built.p).toSorted()).toEqual(Object.keys(native.p).toSorted());
    expect(without(built.p, "cd", "md")).toEqual(without(native.p, "cd", "md"));
  });
});

// Keys the captures do not show in a modify yet: the reference clients wrote them live (RFC 018), and the
// soak of RFC 021 confirms them with the app before a real account is written.
const referenceModifyKeys = new Set(["sb", "pr", "agr"]);

describe("modify shapes", () => {
  const nativeKeys = new Set(
    captures()
      .filter((change) => change.t === 1 && change.e === validatedWrites.task)
      .flatMap((change) => Object.keys(change.p)),
  );

  it("carry only keys the app modifies, or the few the references wrote", () => {
    const patch = modifyTask(
      {
        tt: "t",
        nt: wireNote("n"),
        ss: 3,
        sp: now,
        st: 1,
        sr: null,
        tir: null,
        sb: 0,
        dd: null,
        ato: null,
        tg: [],
        pr: [],
        ar: [],
        agr: [],
      },
      now,
    );
    for (const key of Object.keys(patch.p)) {
      expect(nativeKeys.has(key) || referenceModifyKeys.has(key), key).toBe(true);
    }
  });

  it("stamp the modification time and nothing else", () => {
    const native = captures().find(
      (change) => change.t === 1 && change.p["tt"] === "Spike deadline renamed",
    );
    const built = modifyTask({ tt: "Spike deadline renamed" }, now);
    expect(Object.keys(built.p).toSorted()).toEqual(Object.keys(native?.p ?? {}).toSorted());
    expect(built.p["md"]).toBe(now);
  });

  it("complete and cancel as the app does", () => {
    const canceled = captures().find(
      (change) => change.t === 1 && change.p["ss"] === 2 && Object.keys(change.p).length === 3,
    );
    const built = modifyTask({ ss: 2, sp: now }, now);
    expect(Object.keys(built.p).toSorted()).toEqual(Object.keys(canceled?.p ?? {}).toSorted());
  });

  it("delete a checklist item with an empty property set, as the app deletes", () => {
    const native = captures().find((change) => change.t === 2);
    expect(deleteChecklistItem()).toEqual({ t: 2, e: validatedWrites.checklistItem, p: native?.p });
  });
});

describe("wire values", () => {
  it("write days as Unix seconds at midnight UTC", () => {
    expect(wireDay("2026-12-16")).toBe(1797379200);
    expect(wireDay("0001-01-01")).toBe(-62135596800);
  });

  it("checksum the empty note as zero", () => {
    expect(wireNote("")).toEqual({ _t: "tx", t: 1, ch: 0, v: "" });
  });
});
