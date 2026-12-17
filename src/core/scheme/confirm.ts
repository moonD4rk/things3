import type { Clock } from "../clock.ts";
import type { TaskFilter } from "../readmodel/filter.ts";
import type { Item } from "../readmodel/model.ts";
import type { ReadModel } from "../readmodel/store.ts";
import { equalFold } from "../resolve/resolve.ts";

/** ConfirmOptions tunes how long a write sent through the URL scheme is looked for in the database. */
export interface ConfirmOptions {
  /** budget is how long to keep looking, in milliseconds; the first look always happens. */
  readonly budget: number;
  /** interval is the pause between looks, in milliseconds. */
  readonly interval: number;
  readonly clock: Clock;
  readonly sleep: (milliseconds: number) => Promise<void>;
}

/** defaultConfirmOptions looks for two seconds, every 150 milliseconds, on the system clock. */
export function defaultConfirmOptions(clock: Clock): ConfirmOptions {
  return {
    budget: 2000,
    interval: 150,
    clock,
    sleep: (milliseconds) =>
      new Promise((resolve) => {
        setTimeout(resolve, milliseconds);
      }),
  };
}

/** Confirmation is what looking for a write found: the item as it now stands, or why it is not known. */
export type Confirmation =
  | { readonly kind: "confirmed"; readonly item: Item }
  | { readonly kind: "unconfirmed"; readonly error?: unknown }
  | { readonly kind: "ambiguous" };

/** poll runs check until it answers or the budget runs out; a check that throws is retried. */
export async function poll<T>(
  options: ConfirmOptions,
  check: () => T | undefined,
): Promise<{ readonly found: T } | { readonly error?: unknown }> {
  const deadline = options.clock.now() + options.budget;
  let error: unknown;
  for (;;) {
    try {
      const found = check();
      if (found !== undefined) return { found };
    } catch (failure) {
      error = failure;
    }
    const left = deadline - options.clock.now();
    if (left <= 0) return error === undefined ? {} : { error };
    await options.sleep(Math.min(options.interval, left));
  }
}

/** confirmAdded looks for the one item of a title created since an instant, in Unix seconds. */
export async function confirmAdded(
  model: ReadModel,
  type: Item["type"],
  title: string,
  since: number,
  options: ConfirmOptions,
): Promise<Confirmation> {
  const outcome = await poll(options, () => {
    const filter = { title, createdAfter: since };
    const items: readonly Item[] = type === "todo" ? model.todos(filter) : model.projects(filter);
    const matches = items.filter((item) => equalFold(item.title, title));
    return matches.length === 0 ? undefined : matches;
  });
  if (!("found" in outcome)) return unconfirmed(outcome);
  const [match, other] = outcome.found;
  if (other !== undefined) return { kind: "ambiguous" };
  if (match === undefined) return { kind: "unconfirmed" };
  return { kind: "confirmed", item: current(model, match) ?? match };
}

/** confirmStatus waits for an item to reach a status; complete is confirmed by the status itself. */
export async function confirmStatus(
  model: ReadModel,
  item: Item,
  status: number,
  options: ConfirmOptions,
): Promise<Confirmation> {
  const outcome = await poll(options, () => {
    const now = current(model, item);
    return now?.status === status ? now : undefined;
  });
  return "found" in outcome ? { kind: "confirmed", item: outcome.found } : unconfirmed(outcome);
}

/** confirmModified waits for an item's modification date to advance, or its checklist to change. */
export async function confirmModified(
  model: ReadModel,
  before: Item,
  options: ConfirmOptions,
): Promise<Confirmation> {
  const outcome = await poll(options, () => {
    const now = current(model, before);
    if (now === undefined) return undefined;
    const advanced = (now.modifiedAt ?? 0) > (before.modifiedAt ?? 0);
    return advanced || !sameChecklist(now, before) ? now : undefined;
  });
  return "found" in outcome ? { kind: "confirmed", item: outcome.found } : unconfirmed(outcome);
}

/** current reads an item again, with its checklist when it is a to-do; it is undefined once gone. */
export function current(model: ReadModel, item: Item): Item | undefined {
  const filter: TaskFilter = { uuid: item.uuid, trash: "any", templates: "any", limit: 1 };
  if (item.type === "project") return model.projects(filter)[0];
  return model.todos(filter, { checklist: true })[0];
}

function sameChecklist(a: Item, b: Item): boolean {
  if (a.type !== "todo" || b.type !== "todo") return true;
  return (
    a.checklist.length === b.checklist.length &&
    a.checklist.every((line, index) => line.uuid === b.checklist[index]?.uuid)
  );
}

function unconfirmed(outcome: { readonly error?: unknown }): Confirmation {
  return outcome.error === undefined
    ? { kind: "unconfirmed" }
    : { kind: "unconfirmed", error: outcome.error };
}
