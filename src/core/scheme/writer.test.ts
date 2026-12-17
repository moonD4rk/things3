import { afterEach, describe, expect, it } from "vitest";
import { fixtureCopy } from "../../runtime/node/fixture.ts";
import type { FixtureCopy } from "../../runtime/node/fixture.ts";
import { unchangedMessage } from "../backend.ts";
import { Calendar } from "../readmodel/calendar.ts";
import { statusCompleted } from "../readmodel/model.ts";
import { ReadModel } from "../readmodel/store.ts";
import { resolveTarget } from "../resolve/resolve.ts";
import { poll } from "./confirm.ts";
import type { ConfirmOptions } from "./confirm.ts";
import { readAuthToken, SchemeWriter } from "./writer.ts";

const now = Date.parse("2025-04-01T12:00:00-04:00");
const todoAnytime = "QqhVksfbsAVaNnwB1x3CuD";
const todoChecklist = "3Eva4XFof6zWb9iSfYy4ej";

let copy: FixtureCopy | undefined;
afterEach(() => {
  copy?.remove();
  copy = undefined;
});

// A clock that moves only when confirmation sleeps, so a budget is spent in exact steps.
function steppedConfirm(budget: number): ConfirmOptions & { readonly looks: () => number } {
  let elapsed = 0;
  let sleeps = 0;
  return {
    budget,
    interval: 150,
    clock: { now: () => now + elapsed },
    sleep: (milliseconds) => {
      elapsed += milliseconds;
      sleeps += 1;
      return Promise.resolve();
    },
    looks: () => sleeps + 1,
  };
}

// The app is played by a statement run against the copy when the URL arrives.
function writer(
  app: (url: string) => void,
  confirm: ConfirmOptions,
): { writer: SchemeWriter; model: ReadModel; sent: string[] } {
  copy = fixtureCopy();
  const { db } = copy;
  const model = new ReadModel(db, { now: () => now }, new Calendar("America/New_York"));
  const sent: string[] = [];
  return {
    model,
    sent,
    writer: new SchemeWriter({
      model,
      token: () => readAuthToken(db),
      run: (url) => {
        sent.push(url);
        app(url);
        return Promise.resolve();
      },
      confirm,
    }),
  };
}

function run(sql: string, ...params: (string | number)[]): void {
  if (copy === undefined) throw new Error("no fixture copy");
  copy.db.exec(sql, ...params);
}

describe("confirming a write in the database", () => {
  it("confirms complete by the status itself", async () => {
    const { writer: w, model } = writer(() => {
      run("UPDATE TMTask SET status = 3, stopDate = ? WHERE uuid = ?", now / 1000, todoAnytime);
    }, steppedConfirm(2000));
    const outcome = await w.complete(resolveTarget(model, todoAnytime, "open"), "completed");
    expect(outcome.verified).toBe(true);
    expect(outcome.item?.status).toBe(statusCompleted);
  });

  it("confirms an edit by an advanced modification date or a changed checklist", async () => {
    const edited = writer(() => {
      run(
        "UPDATE TMTask SET title = 'Renamed', userModificationDate = ? WHERE uuid = ?",
        now / 1000,
        todoAnytime,
      );
    }, steppedConfirm(2000));
    const target = resolveTarget(edited.model, todoAnytime, "open");
    const outcome = await edited.writer.edit(target, { title: "Renamed" });
    expect(outcome).toMatchObject({ verified: true, item: { title: "Renamed" } });
    copy?.remove();

    const listed = writer(() => {
      run("DELETE FROM TMChecklistItem WHERE task = ?", todoChecklist);
    }, steppedConfirm(2000));
    const checklist = resolveTarget(listed.model, todoChecklist, "open");
    const cleared = await listed.writer.edit(checklist, { clearChecklist: true });
    expect(cleared.verified).toBe(true);
    expect(cleared.item?.type === "todo" ? cleared.item.checklist : undefined).toEqual([]);
  });

  it("confirms a create by its title among items created since the write", async () => {
    const { writer: w } = writer(() => {
      run(
        "UPDATE TMTask SET title = 'Fresh', creationDate = ? WHERE uuid = ?",
        now / 1000,
        todoAnytime,
      );
    }, steppedConfirm(2000));
    const outcome = await w.addTodo({ title: "fresh" });
    expect(outcome).toMatchObject({ verified: true, item: { uuid: todoAnytime } });
  });

  it("cannot tell which of two same-title creates is the new one", async () => {
    const { writer: w } = writer(() => {
      run(
        "UPDATE TMTask SET title = 'Twin', creationDate = ? WHERE uuid IN (?, ?)",
        now / 1000,
        todoAnytime,
        todoChecklist,
      );
    }, steppedConfirm(2000));
    expect(await w.addTodo({ title: "Twin" })).toEqual({
      verified: false,
      message: "sent to Things; several same-title items exist, cannot identify the created one",
    });
  });

  it("gives up when the budget runs out, having looked every interval", async () => {
    const confirm = steppedConfirm(400);
    const { writer: w, model, sent } = writer(() => undefined, confirm);
    const outcome = await w.schedule(resolveTarget(model, todoAnytime, "open"), {
      when: { kind: "someday" },
    });
    expect(outcome).toEqual({ verified: false, message: "sent to Things, not yet confirmed" });
    expect(sent).toHaveLength(1);
    expect(confirm.looks()).toBe(4);
  });

  it("sends nothing when the item already is as asked", async () => {
    const { writer: w, model, sent } = writer(() => undefined, steppedConfirm(2000));
    const outcome = await w.schedule(resolveTarget(model, todoAnytime, "open"), {
      when: { kind: "anytime" },
    });
    expect(outcome).toMatchObject({ verified: true, message: unchangedMessage });
    expect(sent).toEqual([]);
  });

  it("checks the input before deciding nothing would change", async () => {
    const { writer: w, model } = writer(() => undefined, steppedConfirm(2000));
    const target = resolveTarget(model, todoAnytime, "open");
    await expect(w.edit(target, { title: "x".repeat(4001) })).rejects.toThrow("character limit");
  });

  it("runs one write at a time, each confirmed before the next is sent", async () => {
    const events: string[] = [];
    const stepped = steppedConfirm(300);
    const confirm: ConfirmOptions = {
      ...stepped,
      sleep: async (milliseconds) => {
        events.push("look");
        await stepped.sleep(milliseconds);
      },
    };
    const { writer: w } = writer((url) => {
      events.push(new URL(url).searchParams.get("title") ?? "");
    }, confirm);
    await Promise.all([w.addTodo({ title: "first" }), w.addTodo({ title: "second" })]);
    expect(events).toEqual(["first", "look", "look", "second", "look", "look"]);
  });
});

describe("poll", () => {
  it("retries a check that throws and reports its last error", async () => {
    let calls = 0;
    const outcome = await poll(steppedConfirm(300), () => {
      calls += 1;
      throw new Error(`failure ${calls}`);
    });
    expect(outcome).toEqual({ error: new Error("failure 3") });
  });
});
