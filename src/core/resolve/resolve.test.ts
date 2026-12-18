import { describe, expect, it } from "vitest";
import { equalFold } from "./resolve.ts";

describe("equalFold", () => {
  it.each([
    ["Errand", "errand", true],
    ["ÉTÉ", "été", true],
    ["Σίσυφος", "ΣΊΣΥΦΟΣ", true],
    ["K", "k", true],
    ["straße", "STRASSE", false],
    ["home", "homes", false],
    ["", "", true],
  ])("compares %j and %j as %s, folding one code point at a time like Go", (a, b, equal) => {
    expect(equalFold(a, b)).toBe(equal);
  });
});
