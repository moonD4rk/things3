import { chmodSync, mkdirSync, mkdtempDisposableSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { findLauncher, findProgram } from "./launcher.ts";

const posix = process.platform !== "win32";

function folder(): string {
  const made = mkdtempDisposableSync(join(tmpdir(), "things3-launcher-"));
  onTestFinished(() => {
    made.remove();
  });
  return made.path;
}

function program(path: string): string {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, "");
  chmodSync(path, 0o755);
  return path;
}

describe("findProgram", () => {
  it("returns the first program of that name on PATH", () => {
    const root = folder();
    const second = program(join(root, "second", "claude"));
    mkdirSync(join(root, "first", "claude"), { recursive: true });
    const path = ["", join(root, "missing"), join(root, "first"), join(root, "second")].join(
      delimiter,
    );
    expect(
      findProgram("claude", path, process.platform === "win32" ? "linux" : process.platform),
    ).toBe(second);
    expect(findProgram("codex", path, "linux")).toBeUndefined();
  });

  it.runIf(posix)("skips a file that cannot be executed", () => {
    const root = folder();
    writeFileSync(join(root, "claude"), "");
    chmodSync(join(root, "claude"), 0o644);
    expect(findProgram("claude", root, "linux")).toBeUndefined();
  });

  it("looks for the executable extensions of Windows there", () => {
    const root = folder();
    program(join(root, "claude"));
    const batch = program(join(root, "claude.cmd"));
    expect(findProgram("claude", root, "win32")).toBe(batch);
    const executable = program(join(root, "claude.exe"));
    expect(findProgram("claude", root, "win32")).toBe(executable);
  });
});

describe("findLauncher", () => {
  it("starts a package that npx ran through npx again", () => {
    const script = join("/home", "me", ".npm", "_npx", "0a1b", "node_modules", ".bin", "things3");
    const words = ["npx", "-y", "@moond4rk/things3"];
    expect(findLauncher({ script, node: "/usr/bin/node", path: "", platform: "linux" })).toEqual({
      portable: words,
      absolute: words,
    });
    expect(
      findLauncher({ script, node: "C:\\node.exe", path: "", platform: "win32" }).portable,
    ).toEqual(["cmd", "/c", ...words]);
  });

  it.runIf(posix)(
    "names things3 when PATH leads to this script, and gives full paths besides",
    () => {
      const root = folder();
      const real = program(join(root, "lib", "things3.js"));
      const node = program(join(root, "cellar", "node"));
      symlinkSync(real, join(mkdirOf(root, "bin"), "things3"));
      symlinkSync(node, join(root, "bin", "node"));
      const script = join(root, "bin", "things3");
      expect(
        findLauncher({ script, node, path: join(root, "bin"), platform: process.platform }),
      ).toEqual({ portable: ["things3"], absolute: [join(root, "bin", "node"), script] });
    },
  );

  it.runIf(posix)("gives full paths when PATH leads elsewhere or nowhere", () => {
    const root = folder();
    const script = program(join(root, "checkout", "main.ts"));
    const node = program(join(root, "cellar", "node"));
    program(join(root, "bin", "things3"));
    program(join(root, "bin", "node"));
    for (const path of ["", join(root, "bin")]) {
      expect(findLauncher({ script, node, path, platform: process.platform })).toEqual({
        portable: [node, script],
        absolute: [node, script],
      });
    }
  });

  it("gives full paths on Windows, where the name on PATH is a batch file", () => {
    const root = folder();
    const script = program(join(root, "npm", "node_modules", "things3.js"));
    program(join(root, "npm", "things3.cmd"));
    const node = program(join(root, "nodejs", "node.exe"));
    const path = [join(root, "npm"), join(root, "nodejs")].join(delimiter);
    expect(findLauncher({ script, node, path, platform: "win32" })).toEqual({
      portable: [node, script],
      absolute: [node, script],
    });
  });
});

function mkdirOf(root: string, name: string): string {
  const path = join(root, name);
  mkdirSync(path, { recursive: true });
  return path;
}
