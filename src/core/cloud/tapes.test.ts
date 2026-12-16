import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { NodeSqlDatabase } from "../../runtime/node/sqlite.ts";
import { isRecord } from "../json.ts";
import { appTables, ensureReplicaSchema } from "../replica/schema.ts";
import { foldPage } from "../sync/fold.ts";
import type { FoldIssue } from "../sync/fold.ts";
import { parseAccount, parseHead, parseItemsPage } from "./wire.ts";
import type { ItemsPage } from "./wire.ts";

const tapes = new URL("../../../testdata/tapes/", import.meta.url);

function tape(name: string): unknown {
  return JSON.parse(readFileSync(new URL(name, tapes), "utf8"));
}

function pages(): { start: number; page: ItemsPage; raw: unknown }[] {
  return readdirSync(tapes)
    .flatMap((name) => {
      const start = /^items-(\d+)\.json$/u.exec(name)?.[1];
      return start === undefined ? [] : [{ start: Number(start), raw: tape(name) }];
    })
    .toSorted((a, b) => a.start - b.start)
    .map(({ start, raw }) => ({ start, raw, page: parseItemsPage(raw) }));
}

function typeOf(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  return typeof value;
}

function sorted<T>(entries: [string, T][]): [string, T][] {
  return entries.toSorted(([a], [b]) => a.localeCompare(b));
}

function shape(raws: readonly unknown[]): Record<string, Record<string, string>> {
  const kinds: Record<string, Record<string, Set<string>>> = {};
  const commits = raws.flatMap((raw): unknown[] =>
    isRecord(raw) && Array.isArray(raw["items"]) ? raw["items"] : [],
  );
  for (const commit of commits) {
    if (!isRecord(commit)) continue;
    for (const item of Object.values(commit)) {
      if (!isRecord(item) || !isRecord(item["p"])) continue;
      const keys = (kinds[`${String(item["e"])} t=${String(item["t"])}`] ??= {});
      for (const [key, value] of Object.entries(item["p"])) {
        (keys[key] ??= new Set()).add(typeOf(value));
      }
    }
  }
  return Object.fromEntries(
    sorted(Object.entries(kinds)).map(([kind, keys]) => [
      kind,
      Object.fromEntries(
        sorted(Object.entries(keys)).map(([key, types]) => [
          key,
          [...types].toSorted().join(" | "),
        ]),
      ),
    ]),
  );
}

describe("recorded Things Cloud responses", () => {
  it("parse as an account and a history head", () => {
    expect(parseAccount(tape("account.json"))).toEqual({
      status: "SYAccountStatusActive",
      historyKey: "history-key-1",
    });
    expect(parseHead(tape("head.json"))).toMatchObject({
      latestSchemaVersion: 301,
      isEmpty: false,
    });
  });

  it("fold into a replica without issues", () => {
    const db = new NodeSqlDatabase(":memory:");
    try {
      ensureReplicaSchema(db);
      const issues: FoldIssue[] = [];
      for (const { start, page } of pages()) {
        issues.push(...db.transaction(() => foldPage(db, page.commits, start)).issues);
      }
      expect(issues).toEqual([]);
      const rows = Object.fromEntries(
        appTables.map((table) => [table, db.exec(`SELECT COUNT(*) AS n FROM ${table}`)[0]?.["n"]]),
      );
      expect(rows).toEqual({
        TMTask: 59,
        TMChecklistItem: 13,
        TMArea: 1,
        TMTag: 7,
        TMTaskTag: 6,
        TMAreaTag: 1,
      });
    } finally {
      db.close();
    }
  });

  it("keep the property shapes the codecs were written against", async () => {
    const shapes = shape(pages().map(({ raw }) => raw));
    await expect(`${JSON.stringify(shapes, null, 2)}\n`).toMatchFileSnapshot(
      "../../../testdata/tapes/shape.snapshot.json",
    );
  });
});
