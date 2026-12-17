import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { NodeSqlDatabase } from "../../runtime/node/sqlite.ts";
import { requiredText } from "../sql.ts";
import { fixturePath } from "../../runtime/node/fixture.ts";
import {
  decodeBase58,
  encodeBase58,
  isCanonicalIdentifier,
  randomIdentifier,
} from "./identifier.ts";

describe("identifiers", () => {
  it("round-trips every 16-byte value through Base58", () => {
    fc.assert(
      fc.property(fc.uint8Array({ minLength: 16, maxLength: 16 }), (bytes) => {
        const id = encodeBase58(bytes);
        expect(decodeBase58(id)).toEqual(bytes);
        expect(isCanonicalIdentifier(id)).toBe(true);
      }),
    );
  });

  it("encodes leading zero bytes as leading ones", () => {
    const bytes = new Uint8Array(16);
    bytes[15] = 1;
    expect(encodeBase58(bytes)).toBe(`${"1".repeat(15)}2`);
    expect(isCanonicalIdentifier(encodeBase58(bytes))).toBe(true);
  });

  it("accepts nothing that is not exactly 16 bytes in canonical form", () => {
    fc.assert(
      fc.property(fc.string(), (text) => {
        const bytes = decodeBase58(text);
        const canonical = bytes?.length === 16 && encodeBase58(bytes) === text;
        expect(isCanonicalIdentifier(text)).toBe(canonical);
      }),
    );
    expect(isCanonicalIdentifier("0OIl")).toBe(false);
    expect(isCanonicalIdentifier("1".repeat(17))).toBe(false);
    expect(isCanonicalIdentifier("3C6BBD49-8D11-4FFF-8B0E-B8F33FA9C00A")).toBe(false);
  });

  it("generates canonical identifiers of 21 or 22 characters", () => {
    for (let n = 0; n < 200; n += 1) {
      const id = randomIdentifier();
      expect(isCanonicalIdentifier(id)).toBe(true);
      expect(id.length).toBeGreaterThanOrEqual(21);
      expect(id.length).toBeLessThanOrEqual(22);
    }
    expect(randomIdentifier((bytes) => bytes.fill(0))).toBe("1".repeat(16));
  });

  it("agrees with the identifiers the Things app wrote into the fixture", () => {
    const db = new NodeSqlDatabase(fixturePath, { readOnly: true });
    try {
      const ids = db
        .exec(
          "SELECT uuid FROM TMTask UNION ALL SELECT uuid FROM TMArea UNION ALL SELECT uuid FROM TMTag",
        )
        .map((row) => requiredText(row, "uuid"))
        .filter((id) => !id.includes("TestFixture"));
      expect(ids.length).toBeGreaterThan(50);
      for (const id of ids) expect(isCanonicalIdentifier(id), id).toBe(true);
    } finally {
      db.close();
    }
  });
});
