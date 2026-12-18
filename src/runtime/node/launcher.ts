import { accessSync, constants, realpathSync, statSync } from "node:fs";
import { delimiter, join } from "node:path";
import { packageName } from "./cli/host.ts";
import type { Launcher } from "./cli/host.ts";

/** What decides how this things3 is started again. */
export interface LauncherSource {
  /** The script Node was given, as the command line named it. */
  readonly script: string;
  /** The Node executable that runs it. */
  readonly node: string;
  /** The value of PATH. */
  readonly path: string;
  readonly platform: string;
}

/** Finds a program in the folders of a PATH value, with the executable extensions of Windows there. */
export function findProgram(program: string, path: string, platform: string): string | undefined {
  const extensions = platform === "win32" ? [".exe", ".cmd", ".bat"] : [""];
  for (const folder of path.split(delimiter)) {
    if (folder === "") continue;
    for (const extension of extensions) {
      const candidate = join(folder, program + extension);
      if (isProgram(candidate, platform)) return candidate;
    }
  }
  return undefined;
}

/** Works out the words that start this things3 again from how it was started. */
export function findLauncher(source: LauncherSource): Launcher {
  const windows = source.platform === "win32";
  // A package run by npx lives in a cache that npm may clear, so only npx finds it again.
  if (source.script.split(/[\\/]/u).includes("_npx")) {
    const words = [...(windows ? ["cmd", "/c"] : []), "npx", "-y", packageName];
    return { portable: words, absolute: words };
  }
  const absolute = [stableNode(source), source.script];
  // On Windows the name on PATH is a batch file, which a client cannot start as a program.
  if (windows) return { portable: absolute, absolute };
  const named = findProgram("things3", source.path, source.platform);
  const portable = named !== undefined && sameFile(named, source.script) ? ["things3"] : absolute;
  return { portable, absolute };
}

// Node names its executable with links resolved: a versioned path that an upgrade may remove.
function stableNode(source: LauncherSource): string {
  const named = findProgram("node", source.path, source.platform);
  return named !== undefined && sameFile(named, source.node) ? named : source.node;
}

function isProgram(path: string, platform: string): boolean {
  try {
    if (!statSync(path).isFile()) return false;
    if (platform !== "win32") accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function sameFile(one: string, other: string): boolean {
  try {
    return realpathSync(one) === realpathSync(other);
  } catch {
    return false;
  }
}
