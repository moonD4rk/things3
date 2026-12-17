import { execFile } from "node:child_process";
import { promisify } from "node:util";

/** Execute runs a program with arguments and rejects when it fails. */
export type Execute = (file: string, args: readonly string[]) => Promise<unknown>;

/** SchemeRunner hands things:/// URLs to the Things app on this Mac. */
export interface SchemeRunner {
  /** open shows a URL with open(1), which brings the app forward. */
  readonly open: (url: string) => Promise<boolean>;
  /** send asks the app to handle a URL in the background, so a write does not steal focus. */
  readonly send: (url: string) => Promise<void>;
}

const execFileAsync = promisify(execFile);

/** schemeRunner runs URLs with the given executor; tests pass a recorder instead of the real programs. */
export function schemeRunner(
  execute: Execute = (file, args) => execFileAsync(file, args),
  platform: string = process.platform,
): SchemeRunner {
  const run = async (file: string, args: readonly string[]): Promise<void> => {
    if (platform !== "darwin")
      throw new Error("things3: the URL scheme needs macOS with Things 3 installed");
    try {
      await execute(file, args);
    } catch (error) {
      throw new Error(`things3: URL scheme execution failed: ${failure(error)}`, { cause: error });
    }
  };
  return {
    open: async (url) => {
      await run("open", [url]);
      return true;
    },
    send: (url) =>
      run("osascript", [
        "-e",
        `tell application "Things3" to open location ${JSON.stringify(url)}`,
      ]),
  };
}

function failure(error: unknown): string {
  const stderr =
    error instanceof Error && "stderr" in error && typeof error.stderr === "string"
      ? error.stderr.trim()
      : "";
  if (stderr !== "") return stderr;
  return error instanceof Error ? error.message : String(error);
}
