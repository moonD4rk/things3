import type { Start, Status, TaskType } from "./model.ts";

/** The TMTask.type of each kind of task. */
export const typeCodes: Readonly<Record<TaskType, number>> = Object.freeze({
  todo: 0,
  project: 1,
  heading: 2,
});

/** The TMTask.status of each status. */
export const statusCodes: Readonly<Record<Status, number>> = Object.freeze({
  incomplete: 0,
  canceled: 2,
  completed: 3,
});

/** The TMTask.start of each start. */
export const startCodes: Readonly<Record<Start, number>> = Object.freeze({
  inbox: 0,
  anytime: 1,
  someday: 2,
});

const statuses: readonly Status[] = ["incomplete", "canceled", "completed"];
const starts: readonly Start[] = ["inbox", "anytime", "someday"];

/** Reads a TMTask.status; the app never writes a code outside statusCodes. */
export function decodeStatus(code: number): Status | "unknown" {
  return statuses.find((status) => statusCodes[status] === code) ?? "unknown";
}

/** Reads a TMTask.start; the app never writes a code outside startCodes. */
export function decodeStart(code: number): Start | "unknown" {
  return starts.find((start) => startCodes[start] === code) ?? "unknown";
}
