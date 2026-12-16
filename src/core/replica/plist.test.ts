import { describe, expect, it } from "vitest";
import { fixturePath } from "../../runtime/node/fixture.ts";
import { NodeSqlDatabase } from "../../runtime/node/sqlite.ts";
import { isRecord } from "../json.ts";
import { parsePlist } from "./plist.ts";

const header = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">`;

describe("parsePlist", () => {
  it("decodes every element a repeat rule uses", () => {
    const xml = `${header}
<plist version="1.0">
<dict>
	<key>ed</key>
	<real>64092211200</real>
	<key>fu</key>
	<integer>256</integer>
	<key>of</key>
	<array>
		<dict>
			<key>wd</key>
			<integer>-1</integer>
		</dict>
		<dict/>
	</array>
	<key>name</key>
	<string>a &lt;b&gt; &amp; &#233;&#x1F600;</string>
	<key>empty</key>
	<string/>
	<key>on</key>
	<true/>
	<key>off</key>
	<false/>
	<key>none</key>
	<array/>
</dict>
</plist>`;
    expect(parsePlist(xml)).toEqual({
      ed: 64_092_211_200,
      fu: 256,
      of: [{ wd: -1 }, {}],
      name: "a <b> & é😀",
      empty: "",
      on: true,
      off: false,
      none: [],
    });
  });

  it("refuses what is not a well-formed property list", () => {
    expect(parsePlist("")).toBeUndefined();
    expect(parsePlist('{"fu":16}')).toBeUndefined();
    expect(parsePlist("<plist><dict><key>a</key></dict></plist>")).toBeUndefined();
    expect(
      parsePlist("<plist><dict><key>a</key><integer>x</integer></dict></plist>"),
    ).toBeUndefined();
    expect(parsePlist("<plist><dict><key>a</key><integer>1</integer></dict>")).toBeUndefined();
    expect(parsePlist("<plist><unknown/></plist>")).toBeUndefined();
  });

  it("decodes every repeat rule in the fixture as a dictionary with a frequency unit", () => {
    const db = new NodeSqlDatabase(fixturePath, { readOnly: true });
    try {
      const rules = db
        .exec(
          "SELECT CAST(rt1_recurrenceRule AS TEXT) AS rule FROM TMTask WHERE rt1_recurrenceRule IS NOT NULL",
        )
        .map((row) => parsePlist(String(row["rule"])));
      expect(rules.length).toBeGreaterThan(0);
      const shapes = rules.map((rule) =>
        isRecord(rule) ? `${typeof rule["fu"]} ${Array.isArray(rule["of"])}` : "not a dictionary",
      );
      expect(new Set(shapes)).toEqual(new Set(["number true"]));
    } finally {
      db.close();
    }
  });
});
