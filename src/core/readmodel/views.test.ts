import { afterEach, describe, expect, it } from "vitest";
import { fixtureCopy, fixturePath } from "../../runtime/node/fixture.ts";
import type { FixtureCopy } from "../../runtime/node/fixture.ts";
import { NodeSqlDatabase } from "../../runtime/node/sqlite.ts";
import { addDays, Calendar } from "./calendar.ts";
import { stoppedAt, statusOpen } from "./model.ts";
import type { Item } from "./model.ts";
import { ReadModel } from "./store.ts";
import {
  anytime,
  deadlines,
  inbox,
  logbook,
  someday,
  today,
  trash,
  upcoming,
  view,
  viewNames,
} from "./views.ts";

// Fixture rows behind the view tests, as the Go suite names them; every expectation holds at fixtureNow.
const uuid = {
  todoInbox: "DfYoiXcNLQssk9DkSoJV3Y",
  todoInboxChecklist: "3Eva4XFof6zWb9iSfYy4ej",
  todoInToday: "5pUx6PESj3ctFYbgth1PXY",
  todoAnytime: "QqhVksfbsAVaNnwB1x3CuD",
  todoInProject: "E18tg5qepzrQk9J6jQtb5C",
  todoInArea1: "Q7uN9y3jp5ChZAGjZJhMfY",
  todoInHeading: "HbKGAeZKFDkWH5osSBNHvz",
  todoRepeating: "K9bx7h1xCJdevvyWardZDq",
  todoInArea3: "EJxkdyCLyjJx6wucDPUcvu",
  todoInArea1Tags: "W5JYfjY2xtLdmedQKU6caM",
  todoInDeletedProject: "NoQLFamrMMooAELuBznao8",
  todoOverdueInToday: "KisAmSsnzCcRRumjY4TkVV",
  todoOverdueNotToday: "Cc73oaq1C2mDMpZZUJaBxe",
  todoArrived: "6Hf2qWBjWhq7B1xszwdo34",
  todoScheduled: "7F4vqUNiTvGKaCUfv5pqYG",
  todoSomeday: "JLYSEPFkLfBC5rhGJRa5S1",
  todoTrashed: "Tmt3omxtu61wAoTaSLweQy",
  todoInCanceledProject: "S8QU6gEvQec7XRMkN5Vjwg",
  todoDoneInProject: "5u2yGhP4rMQUmPQYEpGYDd",
  todoTrashedInside: "LeMGbV4SZyMgSRTCWq72Yg",
  template: "N1PJHsbjct4mb1bhcs7aHa",
  projectInArea1: "3x1QqJqfvZyhtw8NSdnZqG",
  projectInToday: "PgsWnDkzXRz6zvofTqtHqn",
  projectNoArea: "TCozQqXVbB2TJkXXXQj2H9",
  projectSomeday: "SmdyProjTestFixture001",
  projectCanceled: "SkLdfSe1MXR5vMV1gMYkHE",
  projectCompleted: "CmpltdProjTestFixture01",
  projectTrashed: "Tc7DABDNNMZvV4ZGB8tLDh",
} as const;

const fixtureNow = Date.parse("2025-04-01T12:00:00-04:00");
const calendar = new Calendar("America/New_York");
const copies: FixtureCopy[] = [];

function fixture(now = fixtureNow): ReadModel {
  return new ReadModel(
    new NodeSqlDatabase(fixturePath, { readOnly: true }),
    { now: () => now },
    calendar,
  );
}

function mutated(...statements: string[]): ReadModel {
  const copy = fixtureCopy(...statements);
  copies.push(copy);
  return new ReadModel(copy.db, { now: () => fixtureNow }, calendar);
}

function uuids(items: readonly Item[]): string[] {
  return items.map((item) => item.uuid);
}

function find(items: readonly Item[], target: string): Item {
  const item = items.find((candidate) => candidate.uuid === target);
  if (item === undefined) throw new Error(`${target} is not in the view`);
  return item;
}

afterEach(() => {
  for (const copy of copies.splice(0)) copy.remove();
});

describe("RFC 016 views", () => {
  it("Inbox: open todos in the Inbox bucket", () => {
    expect(uuids(inbox(fixture())).toSorted()).toEqual(
      [uuid.todoInbox, uuid.todoInboxChecklist].toSorted(),
    );
  });

  it("Today: scheduled into Today, scheduled for a day that has arrived, or with a due deadline not dismissed", () => {
    const items = today(fixture());
    expect(uuids(items).toSorted()).toEqual(
      [
        uuid.todoInToday,
        uuid.todoRepeating,
        uuid.projectInToday,
        uuid.todoArrived,
        uuid.todoOverdueInToday,
      ].toSorted(),
    );
    expect(uuids(items)).not.toContain(uuid.todoOverdueNotToday);
    expect(uuids(items)).not.toContain(uuid.todoScheduled);
    expect(find(items, uuid.projectInToday).type).toBe("project");
    expect(items.every((item) => item.status === statusOpen)).toBe(true);
  });

  it("Today: a day that arrives brings its items in, as the app moves them on its next run", () => {
    const arrival = Date.parse("2026-09-17T08:00:00-04:00");
    expect(uuids(today(fixture(arrival)))).toContain(uuid.todoScheduled);
  });

  it("Today: This Evening comes last", () => {
    const items = today(
      mutated(`UPDATE TMTask SET startBucket = 1 WHERE uuid = '${uuid.todoInToday}'`),
    );
    const last = items.at(-1);
    expect(last?.uuid).toBe(uuid.todoInToday);
    expect(items.slice(0, -1).some((item) => item.type === "todo" && item.evening)).toBe(false);
  });

  it("Upcoming: filed under the start date, a series under its next occurrence, else the deadline", () => {
    const items = upcoming(fixture());
    expect(uuids(items)).toEqual([uuid.todoScheduled, uuid.template, uuid.todoInHeading]);
    expect(items.map((item) => item.startDate ?? item.deadline)).toEqual([
      "2026-09-17",
      "2040-01-01",
      "2040-11-04",
    ]);
    const series = find(items, uuid.template);
    expect(series.template).toBe(true);
    expect(series.deadline).toBeUndefined();
    expect(find(items, uuid.todoInHeading).startDate).toBeUndefined();
  });

  it("Upcoming: scheduled projects belong, and a series with no next occurrence trails without a day", () => {
    const items = upcoming(
      mutated(
        `UPDATE TMTask SET startDate = 132911232 WHERE uuid = '${uuid.projectSomeday}'`,
        `UPDATE TMTask SET rt1_nextInstanceStartDate = NULL WHERE uuid = '${uuid.template}'`,
      ),
    );
    expect(uuids(items)).toEqual([
      uuid.todoScheduled,
      uuid.projectSomeday,
      uuid.todoInHeading,
      uuid.template,
    ]);
    expect(find(items, uuid.projectSomeday).type).toBe("project");
    expect(items.at(-1)?.startDate).toBeUndefined();
  });

  it("Anytime: open todos in the Anytime bucket, never projects", () => {
    const items = anytime(fixture());
    expect(uuids(items).toSorted()).toEqual(
      [
        uuid.todoInToday,
        uuid.todoAnytime,
        uuid.todoInProject,
        uuid.todoInArea1,
        uuid.todoInHeading,
        uuid.todoRepeating,
        uuid.todoInArea3,
        uuid.todoInArea1Tags,
        uuid.todoOverdueInToday,
        uuid.todoOverdueNotToday,
      ].toSorted(),
    );
    expect(items.every((item) => item.type === "todo")).toBe(true);
  });

  it("Anytime: the todos of a Someday project are left out", () => {
    const items = uuids(
      anytime(
        mutated(
          `UPDATE TMTask SET start = 2 WHERE uuid IN ('${uuid.projectNoArea}', '${uuid.projectInArea1}')`,
        ),
      ),
    );
    expect(items).not.toContain(uuid.todoInProject);
    expect(items).not.toContain(uuid.todoInHeading);
    expect(items).toContain(uuid.todoAnytime);
    expect(items).toContain(uuid.todoInArea1);
  });

  it("Anytime: sidebar order keeps each container together, with loose todos first", () => {
    const containers: string[] = [];
    for (const item of anytime(fixture())) {
      const container = item.type === "todo" ? `${item.areaTitle}/${item.projectTitle}` : "";
      if (containers.at(-1) !== container) containers.push(container);
    }
    expect(new Set(containers).size).toBe(containers.length);
    expect(containers[0]).toBe("/");
  });

  it("Someday: unscheduled Someday todos outside projects, then Someday projects", () => {
    const items = someday(fixture());
    expect(uuids(items)).toEqual([uuid.todoSomeday, uuid.projectSomeday]);
    expect(items[1]?.type).toBe("project");
  });

  it("Someday: a Someday todo inside a project stays in its project", () => {
    const model = mutated(
      `UPDATE TMTask SET project = '${uuid.projectNoArea}' WHERE uuid = '${uuid.todoSomeday}'`,
    );
    expect(uuids(someday(model))).toEqual([uuid.projectSomeday]);
  });

  it("Logbook: closed projects, and closed todos whose project is not closed, newest first", () => {
    const items = logbook(fixture());
    const listed = uuids(items);
    expect(listed).toContain(uuid.projectCompleted);
    expect(listed).toContain(uuid.projectCanceled);
    expect(listed).not.toContain(uuid.todoInCanceledProject);
    expect(listed).toContain(uuid.todoDoneInProject);
    const stops = items.map((item) => stoppedAt(item) ?? Number.NaN);
    expect(stops.every((stop) => !Number.isNaN(stop))).toBe(true);
    expect(stops).toEqual(stops.toSorted((a, b) => b - a));
  });

  it("Logbook: a window keeps what closed after its first day", () => {
    const model = fixture();
    const all = logbook(model);
    const newest = calendar.dayOf(Math.max(...all.map((item) => stoppedAt(item) ?? 0)));
    const recent = logbook(model, addDays(newest, -1));
    expect(recent.length).toBeGreaterThan(0);
    expect(recent.length).toBeLessThan(all.length);
    expect(recent.every((item) => calendar.dayOf(stoppedAt(item) ?? 0) === newest)).toBe(true);
    expect(logbook(model, newest)).toEqual([]);
  });

  it("Deadlines: open todos and projects with a deadline, soonest first", () => {
    const items = deadlines(
      mutated(`UPDATE TMTask SET deadline = 132911232 WHERE uuid = '${uuid.projectInToday}'`),
    );
    expect(uuids(items)).toEqual([
      uuid.todoRepeating,
      uuid.todoOverdueInToday,
      uuid.todoOverdueNotToday,
      uuid.projectInToday,
      uuid.todoInHeading,
    ]);
    expect(uuids(items)).not.toContain(uuid.template);
  });

  it("Trash: trashed projects, and trashed todos whose project is not trashed, newest first", () => {
    const items = trash(fixture());
    const listed = uuids(items);
    expect(listed).toContain(uuid.projectTrashed);
    expect(listed).toContain(uuid.todoTrashed);
    expect(listed).not.toContain(uuid.todoTrashedInside);
    expect(listed).not.toContain(uuid.todoInDeletedProject);
    expect(items).toHaveLength(5);
    const changes = items.map((item) => item.modifiedAt ?? 0);
    expect(changes).toEqual(changes.toSorted((a, b) => b - a));
  });

  // RFC 016 days: a window wider than the calendar is no window at all, as Go's clamp made it.
  it("Upcoming, Deadlines, Logbook: a window past the last day keeps every item", () => {
    const model = fixture();
    expect(view(model, "upcoming", 99_999_999)).toEqual(view(model, "upcoming"));
    expect(view(model, "deadlines", 3_000_000)).toEqual(view(model, "deadlines"));
    expect(view(model, "logbook", 200_000_000)).toEqual(view(model, "logbook", 0));
    expect(view(model, "logbook", 0).length).toBeGreaterThan(0);
  });

  it("every view of an empty database is an empty list", () => {
    const model = mutated("DELETE FROM TMTask");
    for (const name of viewNames) expect(view(model, name), name).toEqual([]);
  });
});
