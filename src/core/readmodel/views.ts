import { addDays } from "./calendar.ts";
import type { CalendarDay } from "./calendar.ts";
import type { TaskFilter } from "./filter.ts";
import {
  projectType,
  startAnytime,
  startInbox,
  startSomeday,
  statusOpen,
  todoType,
} from "./model.ts";
import type { Item } from "./model.ts";
import type { ReadModel } from "./store.ts";

/** ViewName names a sidebar list as the tools accept it. */
export type ViewName =
  | "inbox"
  | "today"
  | "upcoming"
  | "anytime"
  | "someday"
  | "logbook"
  | "deadlines"
  | "trash";

/** viewNames lists the sidebar views in sidebar order. */
export const viewNames: readonly ViewName[] = [
  "inbox",
  "today",
  "upcoming",
  "anytime",
  "someday",
  "logbook",
  "deadlines",
  "trash",
];

const todosAndProjects = [todoType, projectType];

function open(types: readonly number[]): TaskFilter {
  return { types, status: statusOpen };
}

/** inbox lists the open to-dos in the Inbox. */
export function inbox(model: ReadModel): Item[] {
  return model.items({ ...open([todoType]), start: startInbox });
}

/** today lists Today as the app does: the This Evening section after the rest, each in Today order. */
export function today(model: ReadModel): Item[] {
  const items = model.items({ ...open(todosAndProjects), inToday: true, order: "today" });
  return items.toSorted((a, b) => Number(isEvening(a)) - Number(isEvening(b)));
}

/** upcoming lists dated items by the day they are filed under, then series that have no next day. */
export function upcoming(model: ReadModel): Item[] {
  return model.items(
    { ...open(todosAndProjects), templates: "any", inUpcoming: true, order: "upcoming" },
    { ...open(todosAndProjects), templates: "only", startDate: { exists: false }, order: "today" },
  );
}

/** anytime lists the open to-dos that can be acted on now, leaving out those of Someday projects. */
export function anytime(model: ReadModel): Item[] {
  return model.items({ ...open([todoType]), start: startAnytime, containerNotSomeday: true });
}

/** someday lists the undated Someday to-dos outside projects, then the Someday projects. */
export function someday(model: ReadModel): Item[] {
  const todos: TaskFilter = {
    ...open([todoType]),
    start: startSomeday,
    startDate: { exists: false },
    hasProject: false,
  };
  return model.items(todos, { ...todos, types: [projectType] });
}

/** logbook lists closed items newest first, after since when it is set, leaving out those of closed projects. */
export function logbook(model: ReadModel, since?: CalendarDay): Item[] {
  return model.items({
    types: todosAndProjects,
    closed: true,
    containerOpen: true,
    stopDate: since === undefined ? { exists: true } : { operator: ">", day: since },
    order: "stoppedFirst",
  });
}

/** deadlines lists open items that have a deadline, soonest first. */
export function deadlines(model: ReadModel): Item[] {
  return model.items({ ...open(todosAndProjects), deadline: { exists: true }, order: "deadline" });
}

/** trash lists trashed items, most recently changed first, leaving out those of trashed projects. */
export function trash(model: ReadModel): Item[] {
  return model.items({
    types: todosAndProjects,
    trash: "only",
    containerNotTrashed: true,
    order: "modifiedFirst",
  });
}

/** view lists a sidebar view; days bounds upcoming and deadlines, and logbook defaults to 30 days, 0 for all. */
export function view(model: ReadModel, name: ViewName, days?: number): Item[] {
  if (name === "inbox") return inbox(model);
  if (name === "today") return today(model);
  if (name === "anytime") return anytime(model);
  if (name === "someday") return someday(model);
  if (name === "trash") return trash(model);
  if (name === "upcoming") {
    return within(upcoming(model), (item) => item.startDate ?? item.deadline, model.today(), days);
  }
  // Overdue items stay in deadlines: they are still due.
  if (name === "deadlines") {
    return within(deadlines(model), (item) => item.deadline, model.today(), days);
  }
  const window = days ?? 30;
  return logbook(model, window > 0 ? addDays(model.today(), -window) : undefined);
}

function within(
  items: Item[],
  dayOf: (item: Item) => CalendarDay | undefined,
  from: CalendarDay,
  days: number | undefined,
): Item[] {
  if (days === undefined || days <= 0) return items;
  const last = addDays(from, days);
  return items.filter((item) => {
    const day = dayOf(item);
    return day !== undefined && day <= last;
  });
}

function isEvening(item: Item): boolean {
  return item.type === "todo" && item.evening;
}
