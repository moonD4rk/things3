import { describe, expect, it } from "vitest";
import { InputError } from "../change/change.ts";
import type { Item, Project, Todo } from "../readmodel/model.ts";
import {
  addProjectUrl,
  addTodoUrl,
  editUrl,
  maxChecklistItems,
  maxNotesLength,
  maxTitleLength,
  scheduleUrl,
} from "./write.ts";

const token = (): string => "token";
const missing = (): string => "";

const base = {
  uuid: "TodoUuid",
  title: "Todo",
  status: 0,
  notes: "",
  start: 1,
  areaUuid: "",
  areaTitle: "",
  tags: [],
  startDate: undefined,
  deadline: undefined,
  reminder: undefined,
  createdAt: undefined,
  modifiedAt: undefined,
  completedAt: undefined,
  canceledAt: undefined,
  trashed: false,
  repeating: false,
  template: false,
  repeat: undefined,
};

const todo: Todo = {
  ...base,
  type: "todo",
  projectUuid: "",
  projectTitle: "",
  headingUuid: "",
  headingTitle: "",
  evening: false,
  checklist: [],
};

const project: Project = { ...base, uuid: "ProjectUuid", type: "project" };

function query(url: string): Record<string, string> {
  return Object.fromEntries(new URL(url).searchParams);
}

describe("URL limits", () => {
  it("counts characters, not UTF-16 units, against the title limit", () => {
    const astral = "😀".repeat(maxTitleLength);
    expect(query(addTodoUrl({ title: astral }))["title"]).toBe(astral);
    expect(() => addTodoUrl({ title: `${astral}x` })).toThrow(
      `things3: title exceeds ${maxTitleLength} character limit`,
    );
    expect(() => addTodoUrl({ title: "x", notes: "n".repeat(maxNotesLength + 1) })).toThrow(
      `things3: notes exceed ${maxNotesLength} character limit`,
    );
  });

  it("refuses values that would split on the separator", () => {
    expect(() => addTodoUrl({ title: "x", checklist: ["a\nb"] })).toThrow(
      "things3: checklist item must not contain a newline",
    );
    expect(() => addProjectUrl({ title: "x", todos: ["a\nb"] })).toThrow(
      "things3: title must not contain a newline",
    );
    const many = Array.from({ length: maxChecklistItems + 1 }, (_, index) => `item ${index}`);
    expect(() => addTodoUrl({ title: "x", checklist: many })).toThrow(
      `things3: checklist exceeds ${maxChecklistItems} item limit`,
    );
    expect(() => editUrl(todo, { appendChecklist: many }, token)).not.toThrow();
  });

  it("reports the last unusable value, as the Go builders did", () => {
    expect(() =>
      addTodoUrl({ title: "x".repeat(maxTitleLength + 1), tags: ["a,b"], checklist: ["c\nd"] }),
    ).toThrow("things3: checklist item must not contain a newline");
  });

  it("raises input errors, but a missing token is the app's failure", () => {
    expect(() => addTodoUrl({ title: "x", tags: ["a,b"] })).toThrow(InputError);
    expect(() => editUrl(todo, { title: "y" }, missing)).toThrow("things3: auth token is empty");
    expect(() => editUrl(todo, { title: "y" }, missing)).not.toThrow(InputError);
  });
});

describe("reminders", () => {
  it("needs a day to put the reminder on", () => {
    expect(() =>
      scheduleUrl(todo, { when: { kind: "someday" }, reminder: { hour: 9, minute: 0 } }, token),
    ).toThrow("things3: reminder requires a concrete date");
    expect(query(addTodoUrl({ title: "x", reminder: { hour: 7, minute: 5 } }))["when"]).toBe(
      "today@07:05",
    );
  });

  it("keeps an evening to-do in This Evening when an edit sets its reminder", () => {
    const evening: Item = { ...todo, evening: true, startDate: "2025-04-01" };
    expect(query(editUrl(evening, { reminder: { hour: 20, minute: 15 } }, token))["when"]).toBe(
      "evening@20:15",
    );
    expect(query(editUrl(project, { title: "y" }, token))).toEqual({
      "auth-token": "token",
      id: "ProjectUuid",
      title: "y",
    });
  });

  it("refuses a reminder on an item with no day, which the scheme would move to today", () => {
    expect(() => editUrl(todo, { reminder: { hour: 9, minute: 0 } }, token)).toThrow(
      "a reminder needs a scheduled day",
    );
  });
});
