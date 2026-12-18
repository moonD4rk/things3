import { describe, expect, it } from "vitest";
import { NodeSqlDatabase } from "../../runtime/node/sqlite.ts";
import { fixturePath } from "../../runtime/node/fixture.ts";
import { Calendar } from "../readmodel/calendar.ts";
import type { TaskFilter } from "../readmodel/filter.ts";
import type { Item } from "../readmodel/model.ts";
import { ReadModel } from "../readmodel/store.ts";
import {
  checkEdit,
  editIsEmpty,
  editUnchanged,
  InputError,
  moveUnchanged,
  parseDate,
  parseTimeOfDay,
  parseWhen,
  checkWellFormed,
  scheduleUnchanged,
  statusUnchanged,
} from "./change.ts";
import type { When } from "./change.ts";

const model = new ReadModel(
  new NodeSqlDatabase(fixturePath, { readOnly: true }),
  { now: () => Date.parse("2025-04-01T12:00:00-04:00") },
  new Calendar("America/New_York"),
);

function item(uuid: string): Item {
  const filter = { uuid, trash: "any", templates: "any" } satisfies TaskFilter;
  const found = model.todos(filter, { checklist: true })[0] ?? model.projects(filter)[0];
  if (found === undefined) throw new Error(`no fixture item ${uuid}`);
  return found;
}

const todoInToday = "5pUx6PESj3ctFYbgth1PXY";
const todoAnytime = "QqhVksfbsAVaNnwB1x3CuD";
const todoSomeday = "JLYSEPFkLfBC5rhGJRa5S1";
const todoInProject = "E18tg5qepzrQk9J6jQtb5C";
const todoInArea1 = "Q7uN9y3jp5ChZAGjZJhMfY";
const todoChecklist = "3Eva4XFof6zWb9iSfYy4ej";
const todoTagged = "W5JYfjY2xtLdmedQKU6caM";
const projectInArea1 = "3x1QqJqfvZyhtw8NSdnZqG";
const area1 = "DciSFacytdrNG1nRaMJPgY";
const area2 = "3UXZmXt9qNMTWL5iZNyrxj";
const projectOfTodo = "TCozQqXVbB2TJkXXXQj2H9";

describe("parsing", () => {
  it("reads a reminder as H:MM or HH:MM", () => {
    expect(parseTimeOfDay("9:30")).toEqual({ hour: 9, minute: 30 });
    expect(parseTimeOfDay("23:59")).toEqual({ hour: 23, minute: 59 });
    for (const text of ["24:00", "9:5", "09:60", " 9:30", "0930", "9am", ""]) {
      expect(() => parseTimeOfDay(text), text).toThrow(InputError);
    }
  });

  it("names the field of a date it cannot read", () => {
    expect(parseDate("deadline", "2024-02-29")).toBe("2024-02-29");
    expect(() => parseDate("deadline", "2025-02-29")).toThrow('invalid deadline "2025-02-29"');
  });

  it("refuses days the app reads as markers, and text that is not valid Unicode", () => {
    expect(() => parseDate("deadline", "4001-01-01")).toThrow(
      "use a day from 1970-01-01 to 4000-12-31",
    );
    expect(() => parseWhen("0001-01-01", "2025-12-31")).toThrow('invalid when "0001-01-01"');
    expect(() => {
      checkWellFormed({ title: "half \ud83d pair" });
    }).toThrow("title must be valid Unicode");
    expect(() => {
      checkWellFormed({ checklist: ["a", "nul \u0000"] });
    }).toThrow("checklist must be");
    expect(() => {
      checkWellFormed({ title: "pair \ud83d\ude00", tags: null });
    }).not.toThrow();
  });

  it("turns when keywords into days in the account's calendar", () => {
    expect(parseWhen("today", "2025-12-31")).toEqual({ kind: "day", day: "2025-12-31" });
    expect(parseWhen("tomorrow", "2025-12-31")).toEqual({ kind: "day", day: "2026-01-01" });
    expect(parseWhen("evening", "2025-12-31")).toEqual({ kind: "evening" });
    expect(() => parseWhen("Today", "2025-12-31")).toThrow("unrecognized when value");
  });
});

describe("edit rules", () => {
  it("treats empty fields as unset", () => {
    expect(editIsEmpty({ prependNotes: "", tags: [], clearNotes: false })).toBe(true);
    expect(editIsEmpty({ clearChecklist: true })).toBe(false);
  });

  it("refuses a checklist change on a project", () => {
    expect(() => {
      checkEdit({ appendChecklist: ["x"] }, item(projectInArea1));
    }).toThrow('"Project in Area 1" is a project, and only todos have a checklist');
    expect(() => {
      checkEdit({ tags: ["a"], clearTags: true }, item(todoAnytime));
    }).toThrow("tags and clear tags are mutually exclusive");
  });
});

describe("unchanged writes", () => {
  it("knows an item already has the status asked for", () => {
    expect(statusUnchanged(item(todoAnytime), "incomplete")).toBe(true);
    expect(statusUnchanged(item(todoAnytime), "completed")).toBe(false);
  });

  it("knows an item is already scheduled as asked, and is unsure otherwise", () => {
    const today = model.today();
    expect(scheduleUnchanged(item(todoAnytime), { when: { kind: "anytime" } }, today)).toBe(true);
    expect(scheduleUnchanged(item(todoSomeday), { when: { kind: "someday" } }, today)).toBe(true);
    expect(scheduleUnchanged(item(todoSomeday), { when: { kind: "anytime" } }, today)).toBe(false);
    // A project's This Evening bucket is not read, so today is never known to hold for it.
    const scheduledToday: Item = { ...item(projectInArea1), start: "anytime", startDate: today };
    expect(scheduleUnchanged(scheduledToday, { when: { kind: "day", day: today } }, today)).toBe(
      false,
    );
    const day: When = { kind: "day", day: "2021-03-28" };
    // A day in the past is never taken as unchanged: the app may move the item to today.
    expect(scheduleUnchanged(item(todoInToday), { when: day }, today)).toBe(false);
    expect(
      scheduleUnchanged(
        item(todoAnytime),
        { when: { kind: "anytime" }, reminder: { hour: 9, minute: 0 } },
        today,
      ),
    ).toBe(false);
  });

  it("knows an item is already where a move would put it", () => {
    expect(moveUnchanged(item(todoInProject), { kind: "project", uuid: projectOfTodo })).toBe(true);
    expect(moveUnchanged(item(todoInArea1), { kind: "area", uuid: area1 })).toBe(true);
    expect(moveUnchanged(item(todoInProject), { kind: "area", uuid: area1 })).toBe(false);
    expect(moveUnchanged(item(projectInArea1), { kind: "area", uuid: area1 })).toBe(true);
    expect(moveUnchanged(item(projectInArea1), { kind: "area", uuid: area2 })).toBe(false);
  });

  it("calls an edit unchanged only when every part of it is", () => {
    const tagged = item(todoTagged);
    expect(editUnchanged(tagged, { tags: ["Errand", "Home"] })).toBe(true);
    expect(editUnchanged(tagged, { addTags: ["Home"], title: tagged.title })).toBe(true);
    expect(editUnchanged(tagged, { addTags: ["Home"], appendNotes: "x" })).toBe(false);
    expect(editUnchanged(tagged, { tags: ["Errand"] })).toBe(false);
    expect(editUnchanged(item(todoAnytime), { clearDeadline: true })).toBe(true);
    expect(editUnchanged(item(todoAnytime), { clearNotes: true })).toBe(false);
    expect(editUnchanged(item(todoAnytime), { notes: "With\nNotes" })).toBe(true);
    expect(editUnchanged(item(todoAnytime), { clearChecklist: true })).toBe(true);
    expect(editUnchanged(item(todoChecklist), { clearChecklist: true })).toBe(false);
    expect(editUnchanged(item(todoAnytime), { checklist: ["a"] })).toBe(false);
  });
});
