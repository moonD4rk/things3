import type { Calendar } from "../readmodel/calendar.ts";
import { startName, statusName, stoppedAt } from "../readmodel/model.ts";
import type { Area, Heading, Item, Tag } from "../readmodel/model.ts";
import { repeatText } from "../readmodel/repeat.ts";
import type { AreaOutput, ItemOutput, Ref, TagOutput } from "./result.ts";

const notesLimit = 200;

/** itemOutput converts a to-do or project to the shape the tools report. */
export function itemOutput(item: Item, calendar: Calendar): ItemOutput {
  const stopped = stoppedAt(item);
  const todo = item.type === "todo" ? item : undefined;
  return {
    type: item.type,
    uuid: item.uuid,
    title: item.title,
    status: statusName(item.status),
    start: startName(item.start),
    ...(item.notes === "" ? {} : { notes: item.notes }),
    ...(todo && todo.projectUuid !== ""
      ? { project: { uuid: todo.projectUuid, title: todo.projectTitle } }
      : {}),
    ...(item.areaUuid === "" ? {} : { area: { uuid: item.areaUuid, title: item.areaTitle } }),
    ...(todo && todo.headingUuid !== ""
      ? { heading: { uuid: todo.headingUuid, title: todo.headingTitle } }
      : {}),
    ...(item.tags.length === 0 ? {} : { tags: item.tags }),
    ...(item.startDate === undefined ? {} : { when: item.startDate }),
    ...(item.deadline === undefined ? {} : { deadline: item.deadline }),
    ...(item.reminder === undefined ? {} : { reminder: item.reminder }),
    ...(todo && todo.checklist.length > 0
      ? {
          checklist: todo.checklist.map((line) => ({
            uuid: line.uuid,
            title: line.title,
            status: statusName(line.status),
          })),
        }
      : {}),
    ...(todo?.evening === true ? { evening: true } : {}),
    ...(item.repeating ? { repeating: true } : {}),
    ...(item.repeat === undefined ? {} : { repeat: repeatText(item.repeat) }),
    ...(item.template ? { template: true } : {}),
    ...(item.trashed ? { trashed: true } : {}),
    ...(stopped === undefined ? {} : { completed_at: calendar.formatInstant(stopped) }),
  };
}

/** shortenNotes cuts the notes of list items to 200 code points and flags each item it cut. */
export function shortenNotes(items: readonly ItemOutput[]): ItemOutput[] {
  return items.map((item) => {
    const points = Array.from(item.notes ?? "");
    if (points.length <= notesLimit) return item;
    return { ...item, notes: points.slice(0, notesLimit).join(""), notes_truncated: true };
  });
}

/** areaOutput converts an area. */
export function areaOutput(area: Area): AreaOutput {
  return {
    uuid: area.uuid,
    title: area.title,
    ...(area.tags.length === 0 ? {} : { tags: area.tags }),
  };
}

/** tagOutput converts a tag. */
export function tagOutput(tag: Tag): TagOutput {
  return {
    uuid: tag.uuid,
    title: tag.title,
    ...(tag.shortcut === "" ? {} : { shortcut: tag.shortcut }),
  };
}

/** headingRef converts a heading to an inline reference. */
export function headingRef(heading: Heading): Ref {
  return { uuid: heading.uuid, title: heading.title };
}
