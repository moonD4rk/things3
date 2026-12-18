import { describe, expect, it } from "vitest";
import { equalsIgnoringCase } from "./text.ts";

describe("equalsIgnoringCase", () => {
  it.each([
    ["Errand", "errand", true],
    ["ÉTÉ", "été", true],
    ["Σίσυφος", "ΣΊΣΥΦΟΣ", true],
    ["K", "k", true],
    ["straße", "STRASSE", false],
    ["home", "homes", false],
    ["", "", true],
  ])("compares %j and %j as %s, folding one code point at a time", (a, b, equal) => {
    expect(equalsIgnoringCase(a, b)).toBe(equal);
  });
});
