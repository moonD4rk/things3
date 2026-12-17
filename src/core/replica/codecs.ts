import type { SqlValue } from "../sql.ts";

/** Decoded is a wire value converted to a column value, or the reason it could not be. */
export type Decoded =
  | { readonly ok: true; readonly value: SqlValue }
  | { readonly ok: false; readonly problem: string };

/** packDay converts a wire day, Unix seconds at midnight UTC, to the app's `year<<16 | month<<12 | day<<7`. */
export function packDay(seconds: number): number {
  const date = new Date(seconds * 1000);
  return (
    (date.getUTCFullYear() << 16) | ((date.getUTCMonth() + 1) << 12) | (date.getUTCDate() << 7)
  );
}

/** unpackDay converts a packed day back to Unix seconds at midnight UTC. */
export function unpackDay(packed: number): number {
  const date = new Date(0);
  date.setUTCFullYear(packed >> 16, ((packed >> 12) & 0xf) - 1, (packed >> 7) & 0x1f);
  return date.getTime() / 1000;
}

/** packTime converts seconds after midnight to the app's packed time of day, `hour<<26 | minute<<20`. */
export function packTime(seconds: number): number {
  return (Math.floor(seconds / 3600) << 26) | (Math.floor((seconds % 3600) / 60) << 20);
}

/** unpackTime converts a packed time of day back to seconds after midnight. */
export function unpackTime(packed: number): number {
  return ((packed >> 26) & 0x1f) * 3600 + ((packed >> 20) & 0x3f) * 60;
}

const secondsPerDay = 86_400;

/** decodeDay reads a wire day: null clears the column. */
export function decodeDay(value: unknown): Decoded {
  if (value === null) return { ok: true, value: null };
  if (typeof value !== "number" || !Number.isFinite(value)) return fail("day", value);
  return { ok: true, value: packDay(value) };
}

/** decodeTime reads a wire time of day in seconds after midnight. */
export function decodeTime(value: unknown): Decoded {
  if (value === null) return { ok: true, value: null };
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < 0 ||
    value >= secondsPerDay
  ) {
    return fail("time of day", value);
  }
  return { ok: true, value: packTime(value) };
}

/** decodeBoolean reads a wire flag, sent as true/false or as 1/0. */
export function decodeBoolean(value: unknown): Decoded {
  if (value === null) return { ok: true, value: null };
  if (value === true || value === 1) return { ok: true, value: 1 };
  if (value === false || value === 0) return { ok: true, value: 0 };
  return fail("boolean", value);
}

/** decodeInteger reads a wire integer. */
export function decodeInteger(value: unknown): Decoded {
  if (value === null) return { ok: true, value: null };
  if (typeof value !== "number" || !Number.isSafeInteger(value)) return fail("integer", value);
  return { ok: true, value };
}

/** decodeReal reads a wire number, such as a timestamp in fractional seconds, as received. */
export function decodeReal(value: unknown): Decoded {
  if (value === null) return { ok: true, value: null };
  if (typeof value !== "number" || !Number.isFinite(value)) return fail("number", value);
  return { ok: true, value };
}

/** decodeText reads a wire string. */
export function decodeText(value: unknown): Decoded {
  if (value === null) return { ok: true, value: null };
  if (typeof value !== "string") return fail("string", value);
  return { ok: true, value };
}

/** decodeFirstId reads a reference list such as `pr` or `ar`, of which the app stores the first element. */
export function decodeFirstId(value: unknown): Decoded {
  if (value === null || typeof value === "string") return { ok: true, value };
  const ids = readIdList(value);
  if (ids === undefined) return fail("identifier list", value);
  return { ok: true, value: ids[0] ?? null };
}

/** decodeJson keeps a structured value, such as a repeat rule, as JSON text. */
export function decodeJson(value: unknown): Decoded {
  if (value === null) return { ok: true, value: null };
  return { ok: true, value: JSON.stringify(value) };
}

/** readIdList reads a list of identifiers, or returns undefined when value is not one. */
export function readIdList(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const entries: readonly unknown[] = value;
  const ids: string[] = [];
  for (const id of entries) {
    if (typeof id !== "string") return undefined;
    ids.push(id);
  }
  return ids;
}

function fail(expected: string, value: unknown): Decoded {
  const got = value === null ? "null" : Array.isArray(value) ? "array" : typeof value;
  return { ok: false, problem: `expected a ${expected}, got ${got}` };
}
