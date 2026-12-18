import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  decodeBoolean,
  decodeDay,
  decodeFirstId,
  decodeJson,
  decodeTime,
  packDay,
  packTime,
  unpackDay,
  unpackTime,
} from "./codecs.ts";

const day = 86_400;

describe("day codec", () => {
  it("packs a wire day the way the app's date.go does", () => {
    expect(packDay(Date.UTC(2025, 3, 1) / 1000)).toBe((2025 << 16) | (4 << 12) | (1 << 7));
    expect(packDay(Date.UTC(2024, 1, 29) / 1000)).toBe((2024 << 16) | (2 << 12) | (29 << 7));
  });

  it("round-trips every day from year 1 to year 9999", () => {
    const first = Date.UTC(1970, 0, 1) / 1000 - 719_162 * day;
    const last = Date.UTC(9999, 11, 31) / 1000;
    fc.assert(
      fc.property(fc.integer({ min: first / day, max: last / day }), (days) => {
        expect(unpackDay(packDay(days * day))).toBe(days * day);
      }),
    );
  });

  it("keeps the unset and per-occurrence sentinels", () => {
    expect(packDay(unpackDay((1 << 16) | (1 << 12) | (1 << 7)))).toBe(
      (1 << 16) | (1 << 12) | (1 << 7),
    );
    expect(packDay(unpackDay((4001 << 16) | (1 << 12) | (1 << 7)))).toBe(
      (4001 << 16) | (1 << 12) | (1 << 7),
    );
  });

  it("treats null as clearing the column and rejects other types", () => {
    expect(decodeDay(null)).toEqual({ ok: true, value: null });
    expect(decodeDay("2025-04-01").ok).toBe(false);
  });
});

describe("time codec", () => {
  it("packs seconds after midnight as hour<<26 | minute<<20", () => {
    expect(packTime(12 * 3600)).toBe(805_306_368);
    expect(packTime(12 * 3600 + 34 * 60)).toBe(840_957_952);
    expect(decodeTime(23 * 3600 + 59 * 60)).toEqual({ ok: true, value: (23 << 26) | (59 << 20) });
  });

  it("round-trips every minute of the day", () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 1439 }), (minute) => {
        expect(unpackTime(packTime(minute * 60))).toBe(minute * 60);
      }),
    );
  });

  it("rejects values outside a day", () => {
    expect(decodeTime(-1).ok).toBe(false);
    expect(decodeTime(day).ok).toBe(false);
    expect(decodeTime(1.5).ok).toBe(false);
  });
});

describe("other codecs", () => {
  it("reads flags sent as booleans or as integers", () => {
    expect(decodeBoolean(true)).toEqual({ ok: true, value: 1 });
    expect(decodeBoolean(0)).toEqual({ ok: true, value: 0 });
    expect(decodeBoolean("yes").ok).toBe(false);
  });

  it("keeps the first identifier of a reference list", () => {
    expect(decodeFirstId(["a", "b"])).toEqual({ ok: true, value: "a" });
    expect(decodeFirstId([])).toEqual({ ok: true, value: null });
    expect(decodeFirstId("legacy")).toEqual({ ok: true, value: "legacy" });
    expect(decodeFirstId([1]).ok).toBe(false);
  });

  it("keeps structured values as JSON text", () => {
    expect(decodeJson({ fu: 16, of: [{ dy: 0 }] })).toEqual({
      ok: true,
      value: '{"fu":16,"of":[{"dy":0}]}',
    });
    expect(decodeJson(null)).toEqual({ ok: true, value: null });
  });
});
