import { copyFileSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NodeSqlDatabase } from "./sqlite.ts";

/** fixturePath is the Things database the tests read: a real one, built by the Go test suite. */
export const fixturePath = new URL("../../../testdata/main.sqlite", import.meta.url).pathname;

/** FixtureCopy is a writable copy of the fixture, for the cases the fixture itself lacks. */
export interface FixtureCopy {
  readonly db: NodeSqlDatabase;
  /** remove closes the copy and deletes it. */
  remove(): void;
}

/** fixtureCopy copies the fixture, with its write-ahead log, into a temporary folder and applies the statements. */
export function fixtureCopy(...statements: readonly string[]): FixtureCopy {
  const folder = mkdtempSync(join(tmpdir(), "things3-fixture-"));
  for (const suffix of ["", "-wal", "-shm"]) {
    if (existsSync(fixturePath + suffix)) {
      copyFileSync(fixturePath + suffix, join(folder, `main.sqlite${suffix}`));
    }
  }
  const db = new NodeSqlDatabase(join(folder, "main.sqlite"));
  for (const statement of statements) db.exec(statement);
  return {
    db,
    remove: () => {
      db.close();
      rmSync(folder, { recursive: true, force: true });
    },
  };
}
