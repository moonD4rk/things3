import { isRecord } from "../json.ts";

/** NotePatch replaces `length` UTF-8 bytes at byte `position`; checksum is the CRC-32 of the result. */
export interface NotePatch {
  readonly position: number;
  readonly length: number;
  readonly replacement: string;
  readonly checksum: number | undefined;
}

/** NoteChange is what a wire `nt` value does to a note: replace it, patch it, or nothing readable. */
export type NoteChange =
  | { readonly kind: "set"; readonly text: string | null }
  | { readonly kind: "patch"; readonly patches: readonly NotePatch[] }
  | { readonly kind: "invalid"; readonly problem: string };

/** PatchResult is the patched text, or why the patches could not be applied. */
export type PatchResult =
  | { readonly ok: true; readonly text: string }
  | { readonly ok: false; readonly problem: string };

/** readNoteChange reads the three note forms: a legacy XML string, a full text, and a delta. */
export function readNoteChange(value: unknown): NoteChange {
  if (value === null) return { kind: "set", text: null };
  if (typeof value === "string") return { kind: "set", text: legacyNoteText(value) };
  if (!isRecord(value)) return { kind: "invalid", problem: "note is neither text nor an object" };
  const format = value["t"];
  if (format === 1) {
    const text = value["v"] ?? "";
    if (typeof text !== "string")
      return { kind: "invalid", problem: "full-text note has no string v" };
    return { kind: "set", text };
  }
  if (format === 2) {
    const patches = readPatches(value["ps"]);
    if (patches === undefined)
      return { kind: "invalid", problem: "delta note has malformed patches" };
    return { kind: "patch", patches };
  }
  return { kind: "invalid", problem: "note has an unknown format" };
}

/** applyNotePatches applies patches in order to current, refusing any that would corrupt the text. */
export function applyNotePatches(current: string, patches: readonly NotePatch[]): PatchResult {
  let bytes = utf8Encoder.encode(current);
  let text = current;
  for (const patch of patches) {
    const end = patch.position + patch.length;
    if (end > bytes.length)
      return { ok: false, problem: "note patch reaches past the end of the text" };
    const replacement = utf8Encoder.encode(patch.replacement);
    const next = new Uint8Array(bytes.length - patch.length + replacement.length);
    next.set(bytes.subarray(0, patch.position), 0);
    next.set(replacement, patch.position);
    next.set(bytes.subarray(end), patch.position + replacement.length);
    bytes = next;
    try {
      text = strictUtf8Decoder.decode(bytes);
    } catch {
      return { ok: false, problem: "note patch splits a UTF-8 character" };
    }
    if (patch.checksum !== undefined && crc32(bytes) !== patch.checksum) {
      return { ok: false, problem: "note patch checksum does not match the patched text" };
    }
  }
  return { ok: true, text };
}

/** crc32 is the IEEE CRC-32 Things uses to checksum note text. */
export function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = (crc >>> 8) ^ (crcTable[(crc ^ byte) & 0xff] ?? 0);
  return (crc ^ 0xffffffff) >>> 0;
}

const utf8Encoder = new TextEncoder();
const strictUtf8Decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function readPatches(value: unknown): NotePatch[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const entries: readonly unknown[] = value;
  const patches: NotePatch[] = [];
  for (const entry of entries) {
    if (!isRecord(entry)) return undefined;
    const position = entry["p"];
    const length = entry["l"];
    const replacement = entry["r"] ?? "";
    const checksum = readChecksum(entry["ch"]);
    if (!isByteCount(position) || !isByteCount(length) || typeof replacement !== "string")
      return undefined;
    if (checksum === false) return undefined;
    patches.push({ position, length, replacement, checksum });
  }
  return patches;
}

function readChecksum(value: unknown): number | undefined | false {
  if (value === undefined || value === null) return undefined;
  return isByteCount(value) ? value : false;
}

function isByteCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

const legacyNote = /^<note\b[^>]*>([\s\S]*)<\/note>$/u;
const legacyNoteEmpty = /^<note\b[^>]*\/>$/u;

function legacyNoteText(value: string): string {
  if (legacyNoteEmpty.test(value)) return "";
  const match = legacyNote.exec(value);
  return match?.[1] === undefined ? value : unescapeXml(match[1]);
}

function unescapeXml(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#[0-9]+|lt|gt|amp|quot|apos);/giu, (entity, name: string) => {
    const lower = name.toLowerCase();
    if (lower.startsWith("#x")) return String.fromCodePoint(Number.parseInt(lower.slice(2), 16));
    if (lower.startsWith("#")) return String.fromCodePoint(Number.parseInt(lower.slice(1), 10));
    return xmlEntities[lower] ?? entity;
  });
}

const xmlEntities: Readonly<Record<string, string>> = {
  lt: "<",
  gt: ">",
  amp: "&",
  quot: '"',
  apos: "'",
};
