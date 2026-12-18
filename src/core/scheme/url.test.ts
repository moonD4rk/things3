import { describe, expect, it } from "vitest";
import { encodeQuery, listIds, searchUrl, showUrl } from "./url.ts";

describe("things:/// links", () => {
  it("shows an item or a built-in list by its id", () => {
    expect(showUrl("5pUx6PESj3ctFYbgth1PXY")).toBe("things:///show?id=5pUx6PESj3ctFYbgth1PXY");
    expect(showUrl(listIds.projects)).toBe("things:///show?id=all-projects");
  });

  it("encodes a search query as Go's url.Values does, with spaces as %20", () => {
    expect(searchUrl("milk & eggs")).toBe("things:///search?query=milk%20%26%20eggs");
    expect(searchUrl("naïve")).toBe("things:///search?query=na%C3%AFve");
  });

  it("escapes the characters encodeURIComponent leaves alone", () => {
    expect(encodeQuery({ query: "!'()*" })).toBe("query=%21%27%28%29%2A");
  });

  it("sorts parameters by name", () => {
    expect(encodeQuery({ title: "b", id: "a" })).toBe("id=a&title=b");
  });
});
