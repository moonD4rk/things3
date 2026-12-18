import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { applyNotePatches, crc32, readNoteChange } from "./notes.ts";
import type { NotePatch } from "./notes.ts";

const encoder = new TextEncoder();

function patch(position: number, length: number, replacement: string, result?: string): NotePatch {
  return {
    position,
    length,
    replacement,
    checksum: result === undefined ? undefined : crc32(encoder.encode(result)),
  };
}

describe("note forms", () => {
  it("reads a full-text note", () => {
    expect(readNoteChange({ _t: "tx", t: 1, ch: 1, v: "Buy milk" })).toEqual({
      kind: "set",
      text: "Buy milk",
    });
    expect(readNoteChange({ _t: "tx", t: 1, ch: 0, v: "" })).toEqual({ kind: "set", text: "" });
  });

  it("reads a legacy XML note", () => {
    expect(readNoteChange('<note xml:space="preserve">a &lt;b&gt; &amp; &#233;</note>')).toEqual({
      kind: "set",
      text: "a <b> & é",
    });
    expect(readNoteChange("<note/>")).toEqual({ kind: "set", text: "" });
    expect(readNoteChange("plain")).toEqual({ kind: "set", text: "plain" });
  });

  it("clears a note sent as null and refuses unknown forms", () => {
    expect(readNoteChange(null)).toEqual({ kind: "set", text: null });
    expect(readNoteChange({ t: 9 }).kind).toBe("invalid");
    expect(readNoteChange([1]).kind).toBe("invalid");
    expect(readNoteChange({ t: 2, ps: [{ p: -1, l: 0 }] }).kind).toBe("invalid");
  });
});

describe("note deltas", () => {
  it("applies positions as UTF-8 byte offsets", () => {
    expect(applyNotePatches("café todo", [patch(5, 0, "!", "café! todo")])).toEqual({
      ok: true,
      text: "café! todo",
    });
  });

  it("applies a suffix patch after a three-byte character", () => {
    const prefix = `${"a".repeat(551)}’${"b".repeat(51)}`;
    expect(encoder.encode(prefix).length).toBe(605);
    const current = `${prefix}${"c".repeat(62)}`;
    const expected = `${prefix}${"d".repeat(64)}`;
    expect(applyNotePatches(current, [patch(605, 62, "d".repeat(64), expected)])).toEqual({
      ok: true,
      text: expected,
    });
  });

  it("refuses a patch that splits a character, overruns the text, or fails its checksum", () => {
    expect(applyNotePatches("café", [patch(4, 1, "x")]).ok).toBe(false);
    expect(applyNotePatches("todo", [patch(3, 5, "x")]).ok).toBe(false);
    expect(applyNotePatches("todo", [{ ...patch(0, 4, "done"), checksum: 0 }]).ok).toBe(false);
  });

  it("matches string splicing for any edit of multi-byte text", () => {
    const text = fc.string({ unit: "grapheme", maxLength: 20 });
    fc.assert(
      fc.property(text, text, text, (before, removed, inserted) => {
        const current = before + removed;
        const offset = encoder.encode(before).length;
        const length = encoder.encode(removed).length;
        const result = applyNotePatches(current, [
          patch(offset, length, inserted, before + inserted),
        ]);
        expect(result).toEqual({ ok: true, text: before + inserted });
      }),
    );
  });

  it("computes the IEEE CRC-32", () => {
    expect(crc32(encoder.encode("123456789"))).toBe(0xcbf43926);
    expect(crc32(new Uint8Array())).toBe(0);
  });
});
