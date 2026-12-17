import type { Calendar } from "../../../core/readmodel/calendar.ts";
import { stoppedAt } from "../../../core/readmodel/model.ts";
import type { Area, Item, Tag } from "../../../core/readmodel/model.ts";
import { equalFold } from "../../../core/resolve/resolve.ts";
import type { Format } from "./render.ts";

/** SortKey is what --sort orders a list by; undefined keeps the list's natural order. */
export type SortKey = "date" | "created" | "modified" | "title";

/** sortKeys are the values --sort accepts. */
export const sortKeys: readonly SortKey[] = ["date", "created", "modified", "title"];

/** defaultPageSize is the page size of every format when -n is not given. */
export const defaultPageSize = 10;

/** ListOptions are the list flags of one command line. */
export interface ListOptions {
  readonly page: number;
  readonly all: boolean;
  readonly sort: SortKey | undefined;
  readonly desc: boolean;
  readonly tag: string | undefined;
  /** limit is -n when given: 0 or less means no paging. */
  readonly limit: number | undefined;
  readonly format: Format;
}

/** Accessors expose what the pipeline needs of one kind of row. */
export interface Accessors<T> {
  tags(row: T): readonly string[];
  /** date is an instant in Unix seconds, or undefined for a row without one. */
  date(row: T): number | undefined;
  created(row: T): number;
  modified(row: T): number;
  title(row: T): string;
}

/** PageMeta describes one page of a list. */
export interface PageMeta {
  readonly total: number;
  /** start and end are 1-based row numbers, 0 when the page is empty. */
  readonly start: number;
  readonly end: number;
  readonly page: number;
  readonly pages: number;
  readonly unlimited: boolean;
}

/** pipeline filters a list by --tag, sorts it by --sort, and cuts out the page --page selects. */
export function pipeline<T>(
  rows: readonly T[],
  accessors: Accessors<T>,
  options: ListOptions,
): { readonly page: readonly T[]; readonly meta: PageMeta } {
  const wanted = options.tag;
  let kept =
    wanted === undefined
      ? [...rows]
      : rows.filter((row) => accessors.tags(row).some((tag) => equalFold(tag, wanted)));
  const key = options.sort;
  if (key !== undefined)
    kept = kept.toSorted((a, b) => compare(a, b, accessors, key, options.desc));
  const total = kept.length;
  const size = pageSize(options);
  if (size === undefined) {
    return { page: kept, meta: { total, start: 0, end: 0, page: 1, pages: 1, unlimited: true } };
  }
  const pages = Math.max(Math.ceil(total / size), 1);
  const offset = (options.page - 1) * size;
  if (offset >= total) {
    return {
      page: [],
      meta: { total, start: 0, end: 0, page: options.page, pages, unlimited: false },
    };
  }
  const end = Math.min(offset + size, total);
  return {
    page: kept.slice(offset, end),
    meta: { total, start: offset + 1, end, page: options.page, pages, unlimited: false },
  };
}

// --all or -n 0 lists everything; otherwise -n sets the page size, 10 without it.
function pageSize(options: ListOptions): number | undefined {
  if (options.all) return undefined;
  if (options.limit !== undefined) return options.limit <= 0 ? undefined : options.limit;
  return defaultPageSize;
}

// Rows without a date sort last in both directions.
function compare<T>(a: T, b: T, accessors: Accessors<T>, key: SortKey, desc: boolean): number {
  if (key === "date") {
    const left = accessors.date(a);
    const right = accessors.date(b);
    if (left === undefined || right === undefined) {
      return Number(left === undefined) - Number(right === undefined);
    }
    return desc ? right - left : left - right;
  }
  let order: number;
  if (key === "created") order = ascending(accessors.created(a), accessors.created(b));
  else if (key === "modified") order = ascending(accessors.modified(a), accessors.modified(b));
  else order = ascending(accessors.title(a).toLowerCase(), accessors.title(b).toLowerCase());
  return desc ? -order : order;
}

function ascending<T extends string | number>(a: T, b: T): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

/** footer is the pagination line under a text list, or undefined when one page shows the whole list. */
export function footer(meta: PageMeta): string | undefined {
  if (meta.unlimited) return undefined;
  const shown = meta.start > 0 ? meta.end - meta.start + 1 : 0;
  if (meta.total <= shown && meta.page <= 1) return undefined;
  let line = `-- ${meta.start}-${meta.end} of ${meta.total} (page ${meta.page}/${meta.pages})`;
  if (meta.page < meta.pages) line += ` | next: --page ${meta.page + 1}`;
  return `${line} | all: --all`;
}

/** itemAccessors adapt to-dos and projects; their date is the one a row shows. */
export function itemAccessors(calendar: Calendar): Accessors<Item> {
  return {
    tags: (item) => item.tags,
    date: (item) => {
      const stopped = stoppedAt(item);
      if (stopped !== undefined) return stopped;
      const day = item.deadline ?? item.startDate;
      return day === undefined ? undefined : calendar.startOf(day);
    },
    created: (item) => item.createdAt ?? Number.NEGATIVE_INFINITY,
    modified: (item) => item.modifiedAt ?? Number.NEGATIVE_INFINITY,
    title: (item) => item.title,
  };
}

/** areaAccessors adapt areas, which carry no dates: --tag filters by the area's own tags. */
export const areaAccessors: Accessors<Area> = {
  tags: (area) => area.tags,
  date: () => undefined,
  created: () => 0,
  modified: () => 0,
  title: (area) => area.title,
};

/** tagAccessors adapt tags, which carry no dates: --tag matches the tag's own title. */
export const tagAccessors: Accessors<Tag> = {
  tags: (tag) => [tag.title],
  date: () => undefined,
  created: () => 0,
  modified: () => 0,
  title: (tag) => tag.title,
};

/** ItemGroup is a labeled run of rows in a sectioned text list. */
export interface ItemGroup {
  readonly header: string;
  readonly items: readonly Item[];
}

/** groupBy buckets rows under headers in the order the headers first appear. */
export function groupBy(items: readonly Item[], header: (item: Item) => string): ItemGroup[] {
  const groups = new Map<string, Item[]>();
  for (const item of items) {
    const key = header(item);
    const members = groups.get(key);
    if (members === undefined) groups.set(key, [item]);
    else members.push(item);
  }
  return [...groups].map(([key, members]) => ({ header: key, items: members }));
}
