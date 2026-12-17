import { copyFileSync, existsSync, mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NodeSqlDatabase } from "./sqlite.ts";

/** The Things database the tests read: a real one, made by the Things app. */
export const fixturePath = join(import.meta.dirname, "../../../testdata/main.sqlite");

/** A writable copy of the fixture, for the cases the fixture itself lacks; disposing it deletes it. */
export interface FixtureCopy extends Disposable {
  readonly db: NodeSqlDatabase;
}

/** Copies the fixture, with its write-ahead log, into a temporary folder and applies the statements. */
export function fixtureCopy(...statements: readonly string[]): FixtureCopy {
  using stack = new DisposableStack();
  const folder = stack.use(mkdtempDisposableSync(join(tmpdir(), "things3-fixture-")));
  for (const suffix of ["", "-wal", "-shm"]) {
    if (existsSync(fixturePath + suffix)) {
      copyFileSync(fixturePath + suffix, join(folder.path, `main.sqlite${suffix}`));
    }
  }
  const db = stack.use(new NodeSqlDatabase(join(folder.path, "main.sqlite")));
  for (const statement of statements) db.exec(statement);
  const owned = stack.move();
  return {
    db,
    [Symbol.dispose]: () => {
      owned.dispose();
    },
  };
}
