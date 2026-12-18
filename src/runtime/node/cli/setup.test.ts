import {
  existsSync,
  mkdirSync,
  mkdtempDisposableSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { isRecord } from "../../../core/json.ts";
import { version } from "../../../core/version.ts";
import { runCli } from "./cli.ts";
import { commands } from "./commands.ts";
import type { Environment } from "./context.ts";
import { fakeHost } from "./fake-host.ts";
import type { FakeHost } from "./fake-host.ts";
import { skillStub } from "./guide.ts";
import type { Launcher, ProgramResult } from "./host.ts";

const claude = join("/usr/local/bin", "claude");

/** A home folder for one test, with the agents it asks for, and the command line run on it. */
interface Machine {
  readonly home: string;
  readonly host: FakeHost;
  /** The programs that start things3 on this machine by full path. */
  readonly node: string;
  readonly script: string;
  /** Where Claude Code keeps its user-scope servers. */
  readonly codeSettings: string;
  readonly skill: string;
  /** Where Claude Desktop keeps its servers. */
  readonly desktopSettings: string;
  run(...args: string[]): Promise<{ code: number; stdout: string; stderr: string }>;
}

interface MachineOptions {
  readonly platform?: string;
  /** Whether Claude Code's folder is there and claude is on PATH. */
  readonly code?: boolean;
  /** Whether Claude Desktop's folder is there, where macOS keeps it. */
  readonly desktop?: boolean;
  readonly claudeOnPath?: boolean;
  /** Makes every run of claude fail with this message. */
  readonly claudeFails?: string;
  readonly launcher?: Launcher;
  /** The environment, given the home folder. */
  readonly variables?: (home: string) => Record<string, string>;
}

function machine(options: MachineOptions = {}): Machine {
  const folder = mkdtempDisposableSync(join(tmpdir(), "things3-setup-"));
  onTestFinished(() => {
    folder.remove();
  });
  const home = folder.path;
  const variables = options.variables?.(home) ?? {};
  const codeFolder = variables["CLAUDE_CONFIG_DIR"] ?? join(home, ".claude");
  const codeSettings = join(variables["CLAUDE_CONFIG_DIR"] ?? home, ".claude.json");
  const desktopFolder = join(home, "Library", "Application Support", "Claude");
  const desktopSettings = join(desktopFolder, "claude_desktop_config.json");
  const node = join(home, "bin", "node");
  const script = join(home, "bin", "things3");
  mkdirSync(join(home, "bin"));
  writeFileSync(node, "");
  writeFileSync(script, "");
  if (options.code !== false) mkdirSync(codeFolder, { recursive: true });
  if (options.desktop !== false) mkdirSync(desktopFolder, { recursive: true });
  const host = fakeHost({
    home,
    variables,
    ...(options.platform === undefined ? {} : { platform: options.platform }),
    programs: (options.claudeOnPath ?? options.code !== false) ? { claude } : {},
    launcher: options.launcher ?? { portable: ["things3"], absolute: [node, script] },
    run: (_program, args) =>
      options.claudeFails === undefined
        ? fakeClaude(codeSettings, args)
        : { code: 1, stdout: "", stderr: `${options.claudeFails}\n` },
  });
  return {
    home,
    host,
    node,
    script,
    codeSettings,
    skill: join(codeFolder, "skills", "things3", "SKILL.md"),
    desktopSettings,
    run: async (...args) => {
      let stdout = "";
      let stderr = "";
      const env: Environment = {
        stdout: (text) => {
          stdout += text;
        },
        stderr: (text) => {
          stderr += text;
        },
        open: () => {
          throw new Error("setup opens no backend");
        },
        serve: () => Promise.reject(new Error("setup serves nothing")),
        host,
      };
      const code = await runCli(args, env);
      return { code, stdout, stderr };
    },
  };
}

/** Answers `claude mcp add` and `claude mcp remove` at user scope as Claude Code does. */
function fakeClaude(settings: string, args: readonly string[]): ProgramResult {
  const [, verb, , , name = "", , ...words] = args;
  const servers = serversIn(settings);
  const present = Object.hasOwn(servers, name);
  if (verb === "add") {
    if (present) {
      return { code: 1, stdout: "", stderr: `MCP server ${name} already exists in user config\n` };
    }
    const [program = "", ...rest] = words;
    writeServers(settings, {
      ...servers,
      [name]: { type: "stdio", command: program, args: rest, env: {} },
    });
    return { code: 0, stdout: `Added stdio MCP server ${name}\n`, stderr: "" };
  }
  if (!present) {
    return { code: 1, stdout: "", stderr: `No MCP server named "${name}" in user scope\n` };
  }
  const kept = Object.entries(servers).filter(([key]) => key !== name);
  writeServers(settings, Object.fromEntries(kept));
  return { code: 0, stdout: `Removed MCP server ${name}\n`, stderr: "" };
}

function readSettings(path: string): Record<string, unknown> {
  const parsed: unknown = existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {};
  return isRecord(parsed) ? parsed : {};
}

function serversIn(path: string): Record<string, unknown> {
  const servers = readSettings(path)["mcpServers"];
  return isRecord(servers) ? servers : {};
}

function writeServers(path: string, servers: Record<string, unknown>): void {
  writeFileSync(path, JSON.stringify({ ...readSettings(path), mcpServers: servers }));
}

const addThings3 = [claude, "mcp", "add", "--scope", "user", "things3", "--", "things3", "mcp"];
const removeThings3 = [claude, "mcp", "remove", "--scope", "user", "things3"];

describe("setup", () => {
  it("registers the server and installs the skill in every agent it finds", async () => {
    const mac = machine();
    const ran = await mac.run("setup");
    expect(ran).toMatchObject({ code: 0, stderr: "" });
    expect(mac.host.ran).toEqual([addThings3]);
    expect(serversIn(mac.codeSettings)["things3"]).toMatchObject({
      command: "things3",
      args: ["mcp"],
    });
    expect(readFileSync(mac.skill, "utf8")).toBe(skillStub("things3"));
    expect(serversIn(mac.desktopSettings)["things3"]).toEqual({
      command: mac.node,
      args: [mac.script, "mcp"],
    });
    expect(ran.stdout).toBe(
      [
        "Claude Code",
        "  mcp    added        things3 mcp",
        `  skill  added        ${mac.skill}`,
        "",
        "Claude Desktop",
        `  mcp    added        ${mac.node} ${mac.script} mcp`,
        "  skill  unsupported  a skill is added in the app",
        "",
        "Restart Claude Code and Claude Desktop to load the change.",
        "To let an assistant write, turn on Things URLs in the Things app's settings.",
        "",
      ].join("\n"),
    );
  });

  it("changes nothing when run again", async () => {
    const mac = machine();
    await mac.run("setup");
    const before = readFileSync(mac.desktopSettings, "utf8");
    const again = await mac.run("setup");
    expect(again.code).toBe(0);
    expect(mac.host.ran).toEqual([addThings3]);
    expect(readFileSync(mac.desktopSettings, "utf8")).toBe(before);
    expect(again.stdout).toBe(
      [
        "Claude Code",
        "  mcp    current      things3 mcp",
        `  skill  current      ${mac.skill}`,
        "",
        "Claude Desktop",
        `  mcp    current      ${mac.node} ${mac.script} mcp`,
        "  skill  unsupported  a skill is added in the app",
        "",
      ].join("\n"),
    );
  });

  it("keeps the rest of Claude Desktop's settings, and the file's mode", async () => {
    const mac = machine({ code: false });
    const other = { command: "other", args: [], env: { TOKEN: "kept" } };
    writeFileSync(
      mac.desktopSettings,
      JSON.stringify({ preferences: { theme: "dark" }, mcpServers: { other } }),
      { mode: 0o600 },
    );
    expect((await mac.run("setup")).code).toBe(0);
    expect(readSettings(mac.desktopSettings)).toEqual({
      preferences: { theme: "dark" },
      mcpServers: { other, things3: { command: mac.node, args: [mac.script, "mcp"] } },
    });
  });

  it.runIf(process.platform !== "win32")(
    "keeps the mode of Claude Desktop's settings",
    async () => {
      const mac = machine({ code: false });
      writeFileSync(mac.desktopSettings, "{}", { mode: 0o640 });
      await mac.run("setup");
      expect(statSync(mac.desktopSettings).mode & 0o777).toBe(0o640);
      const fresh = machine({ code: false });
      await fresh.run("setup");
      expect(statSync(fresh.desktopSettings).mode & 0o777).toBe(0o600);
    },
  );

  it("leaves an entry it did not write, and replaces it with --force", async () => {
    const mac = machine({ desktop: false });
    const wrapper = join("/opt", "scripts", "mcp-things3.sh");
    writeServers(mac.codeSettings, { things3: { type: "stdio", command: wrapper, args: [] } });
    const kept = await mac.run("setup", "--only", "mcp");
    expect(kept.code).toBe(1);
    expect(kept.stdout).toContain(`  mcp    skipped      ${wrapper}\n`);
    expect(kept.stderr).toBe(
      `Error: Claude Code has a things3 server that setup did not write (${wrapper}); rerun with --force to replace it\n`,
    );
    expect(mac.host.ran).toEqual([]);

    const forced = await mac.run("setup", "--only", "mcp", "--force");
    expect(forced.code).toBe(0);
    expect(forced.stdout).toContain("  mcp    replaced     things3 mcp\n");
    expect(mac.host.ran).toEqual([removeThings3, addThings3]);
  });

  it("updates its own entry when the options change, keeping what else the entry holds", async () => {
    const mac = machine({ code: false });
    await mac.run("setup");
    const settings = readSettings(mac.desktopSettings);
    const servers = serversIn(mac.desktopSettings);
    const entry = isRecord(servers["things3"]) ? servers["things3"] : {};
    writeFileSync(
      mac.desktopSettings,
      JSON.stringify({ ...settings, mcpServers: { things3: { ...entry, env: { A: "1" } } } }),
    );
    const ran = await mac.run("setup", "--read-only");
    expect(ran.stdout).toContain(
      `  mcp    updated      ${mac.node} ${mac.script} mcp --read-only\n`,
    );
    expect(serversIn(mac.desktopSettings)["things3"]).toEqual({
      command: mac.node,
      args: [mac.script, "mcp", "--read-only"],
      env: { A: "1" },
    });
  });

  it("repairs an entry of its own whose program is gone", async () => {
    const mac = machine({ desktop: false });
    const gone = join(mac.home, "old", "bin", "things3");
    writeServers(mac.codeSettings, { things3: { type: "stdio", command: gone, args: ["mcp"] } });
    const status = await mac.run("setup", "status", "--only", "mcp");
    expect(status.stdout).toBe(
      `Claude Code\n  mcp    broken       ${gone} mcp\n\nClaude Desktop (not found)\n`,
    );
    const ran = await mac.run("setup", "--only", "mcp");
    expect(ran).toMatchObject({ code: 0 });
    expect(ran.stdout).toContain("  mcp    updated      things3 mcp\n");
    expect(mac.host.ran).toEqual([removeThings3, addThings3]);
  });

  it("refreshes a skill it wrote, and leaves one it did not", async () => {
    const mac = machine({ desktop: false });
    mkdirSync(join(mac.skill, ".."), { recursive: true });
    writeFileSync(mac.skill, skillStub("an-older-things3"));
    const refreshed = await mac.run("setup", "--only", "skill");
    expect(refreshed.stdout).toBe(
      [
        "Claude Code",
        `  skill  updated      ${mac.skill}`,
        "",
        "Claude Desktop (not found)",
        "",
        "Restart Claude Code to load the change.",
        "To let an assistant write, turn on Things URLs in the Things app's settings.",
        "",
      ].join("\n"),
    );
    expect(readFileSync(mac.skill, "utf8")).toBe(skillStub("things3"));

    writeFileSync(mac.skill, "---\nname: things3\n---\nMy own notes.\n");
    const kept = await mac.run("setup", "--only", "skill");
    expect(kept.code).toBe(1);
    expect(kept.stderr).toContain("has a things3 skill that setup did not write");
    expect(readFileSync(mac.skill, "utf8")).toBe("---\nname: things3\n---\nMy own notes.\n");
  });

  it("prints what a dry run would do and does none of it", async () => {
    const mac = machine();
    const ran = await mac.run("setup", "--dry-run", "--json");
    expect(ran.code).toBe(0);
    const report: unknown = JSON.parse(ran.stdout);
    expect(report).toMatchObject({
      action: "setup",
      dry_run: true,
      agents: [
        {
          agent: "claude-code",
          found: true,
          parts: [
            { part: "mcp", state: "missing", change: "added", detail: "things3 mcp" },
            { part: "skill", state: "missing", change: "added" },
          ],
        },
        { agent: "claude-desktop", parts: [{ change: "added" }, { state: "unsupported" }] },
      ],
    });
    expect(mac.host.ran).toEqual([]);
    expect(existsSync(mac.skill)).toBe(false);
    expect(existsSync(mac.desktopSettings)).toBe(false);
    expect((await mac.run("setup", "--dry-run")).stdout).toMatch(
      /\n\nDry run: nothing was changed\.\n$/u,
    );
  });

  it("passes the backend and the server's options on, and says what the cloud backend needs", async () => {
    const mac = machine();
    const ran = await mac.run("setup", "--backend", "cloud", "--read-only");
    expect(ran.code).toBe(0);
    expect(mac.host.ran).toEqual([[...addThings3, "--backend", "cloud", "--read-only"]]);
    expect(ran.stdout).toContain(
      "The server reads THINGS_EMAIL and THINGS_PASSWORD from its environment; setup never stores them.\n",
    );
    expect(ran.stdout).toContain(
      `add both to "env" of the things3 entry in ${mac.desktopSettings}.`,
    );
    expect(ran.stdout).not.toContain("Things URLs");
  });

  it("takes the backend from THINGS_BACKEND, and refuses the local one off a Mac", async () => {
    const linux = machine({ platform: "linux" });
    expect(await linux.run("setup")).toMatchObject({
      code: 1,
      stderr:
        "Error: the local backend needs a Mac that runs Things: rerun with --backend cloud to reach the account through Things Cloud\n",
    });
    const cloud = machine({
      platform: "linux",
      variables: () => ({ THINGS_BACKEND: "cloud" }),
    });
    expect((await cloud.run("setup")).code).toBe(0);
    expect(cloud.host.ran).toEqual([[...addThings3, "--backend", "cloud"]]);
    expect((await cloud.run("setup", "--backend", "moon")).stderr).toBe(
      'Error: invalid backend "moon": use local or cloud\n',
    );
  });

  it("sets up only the agents and the part it is asked for", async () => {
    const mac = machine();
    const ran = await mac.run("setup", "--agent", "claude-desktop");
    expect(ran.stdout).toMatch(/^Claude Desktop\n/u);
    expect(mac.host.ran).toEqual([]);
    expect(existsSync(mac.skill)).toBe(false);
    expect((await mac.run("setup", "--agent", "cursor")).stderr).toBe(
      'Error: unknown agent "cursor": use claude-code or claude-desktop\n',
    );
    expect((await mac.run("setup", "--only", "hook")).stderr).toBe(
      'Error: --only takes mcp or skill, not "hook"\n',
    );
    const without = machine({ desktop: false });
    expect((await without.run("setup", "--agent", "claude-desktop")).stderr).toBe(
      "Error: Claude Desktop was not found on this machine\n",
    );
  });

  it("says what to do when no agent is found", async () => {
    const bare = machine({ code: false, desktop: false });
    const ran = await bare.run("setup");
    expect(ran.code).toBe(1);
    expect(ran.stdout).toBe("");
    expect(ran.stderr).toBe(
      'Error: no agent was found: setup knows Claude Code and Claude Desktop. For another MCP client, register "things3 mcp" as a stdio server; an agent with a shell can run "things3 guide" instead.\n',
    );
  });

  it("reports a failure of claude and goes on with the rest", async () => {
    const mac = machine({ claudeFails: "not signed in" });
    const ran = await mac.run("setup");
    expect(ran.code).toBe(1);
    expect(ran.stdout).toContain("  mcp    failed       claude mcp add failed: not signed in\n");
    expect(ran.stdout).toContain(`  skill  added        ${mac.skill}\n`);
    expect(ran.stderr).toBe("Error: Claude Code mcp: claude mcp add failed: not signed in\n");
    expect(existsSync(mac.desktopSettings)).toBe(true);
  });

  it("installs the skill without claude on PATH, and says how to add the server by hand", async () => {
    const mac = machine({ claudeOnPath: false, desktop: false });
    const ran = await mac.run("setup");
    expect(ran.code).toBe(0);
    expect(ran.stdout).toContain("  mcp    unavailable  claude is not on PATH\n");
    expect(existsSync(mac.skill)).toBe(true);
  });

  it("does not touch settings it cannot read", async () => {
    const mac = machine({ code: false });
    writeFileSync(mac.desktopSettings, "{ not json");
    const ran = await mac.run("setup");
    expect(ran.code).toBe(1);
    expect(ran.stderr).toBe(`Error: ${mac.desktopSettings} is not valid JSON\n`);
    expect(readFileSync(mac.desktopSettings, "utf8")).toBe("{ not json");
  });

  it("finds Claude Code's files under CLAUDE_CONFIG_DIR", async () => {
    const mac = machine({
      desktop: false,
      variables: (home) => ({ CLAUDE_CONFIG_DIR: join(home, "elsewhere") }),
    });
    expect((await mac.run("setup")).code).toBe(0);
    expect(mac.codeSettings).toBe(join(mac.home, "elsewhere", ".claude.json"));
    expect(serversIn(mac.codeSettings)["things3"]).toBeDefined();
    expect(mac.skill).toBe(join(mac.home, "elsewhere", "skills", "things3", "SKILL.md"));
    expect(existsSync(mac.skill)).toBe(true);
    expect(existsSync(join(mac.home, ".claude"))).toBe(false);
  });

  it("uses Claude Desktop's folder under APPDATA on Windows, and none on Linux", async () => {
    const windows = machine({
      code: false,
      desktop: false,
      platform: "win32",
      variables: (home) => ({
        APPDATA: join(home, "AppData", "Roaming"),
        THINGS_BACKEND: "cloud",
      }),
    });
    const folder = join(windows.home, "AppData", "Roaming", "Claude");
    mkdirSync(folder, { recursive: true });
    expect((await windows.run("setup")).code).toBe(0);
    expect(serversIn(join(folder, "claude_desktop_config.json"))["things3"]).toEqual({
      command: windows.node,
      args: [windows.script, "mcp", "--backend", "cloud"],
    });
    const linux = machine({ code: false, platform: "linux" });
    expect((await linux.run("setup", "status")).stdout).toBe(
      "Claude Code (not found)\n\nClaude Desktop (not found)\n",
    );
  });
});

describe("setup status and remove", () => {
  it("reports each part, as text and as JSON", async () => {
    const mac = machine();
    expect((await mac.run("setup", "status")).stdout).toBe(
      [
        "Claude Code",
        "  mcp    missing      things3 mcp",
        `  skill  missing      ${mac.skill}`,
        "",
        "Claude Desktop",
        `  mcp    missing      ${mac.node} ${mac.script} mcp`,
        "  skill  unsupported  a skill is added in the app",
        "",
      ].join("\n"),
    );
    await mac.run("setup", "--read-only");
    const report: unknown = JSON.parse((await mac.run("setup", "status", "--json")).stdout);
    expect(report).toEqual({
      action: "status",
      agents: [
        {
          agent: "claude-code",
          name: "Claude Code",
          found: true,
          parts: [
            { part: "mcp", state: "installed", detail: "things3 mcp --read-only" },
            { part: "skill", state: "installed", detail: mac.skill },
          ],
        },
        {
          agent: "claude-desktop",
          name: "Claude Desktop",
          found: true,
          parts: [
            {
              part: "mcp",
              state: "installed",
              detail: `${mac.node} ${mac.script} mcp --read-only`,
            },
            { part: "skill", state: "unsupported", detail: "a skill is added in the app" },
          ],
        },
      ],
    });
  });

  it("removes what setup installed and nothing else", async () => {
    const mac = machine();
    writeFileSync(mac.desktopSettings, JSON.stringify({ mcpServers: { other: { command: "o" } } }));
    await mac.run("setup");
    const ran = await mac.run("setup", "remove");
    expect(ran.code).toBe(0);
    expect(ran.stdout).toBe(
      [
        "Claude Code",
        "  mcp    removed      things3 mcp",
        `  skill  removed      ${mac.skill}`,
        "",
        "Claude Desktop",
        `  mcp    removed      ${mac.node} ${mac.script} mcp`,
        "  skill  unsupported  a skill is added in the app",
        "",
      ].join("\n"),
    );
    expect(mac.host.ran).toEqual([addThings3, removeThings3]);
    expect(existsSync(join(mac.skill, ".."))).toBe(false);
    expect(serversIn(mac.desktopSettings)).toEqual({ other: { command: "o" } });
    expect((await mac.run("setup", "remove")).stdout).toContain(
      "  mcp    missing      things3 mcp\n",
    );
  });

  it("removes an entry setup did not write only with --force, and nothing in a dry run", async () => {
    const mac = machine({ desktop: false });
    writeServers(mac.codeSettings, { things3: { type: "http", url: "https://example.test/mcp" } });
    const kept = await mac.run("setup", "remove");
    expect(kept.code).toBe(1);
    expect(kept.stdout).toContain("  mcp    skipped      not a command\n");
    expect(kept.stderr).toContain("rerun with --force to remove it");
    const dry = await mac.run("setup", "remove", "--force", "--dry-run");
    expect(dry.stdout).toContain("  mcp    removed      not a command\n");
    expect(mac.host.ran).toEqual([]);
    expect((await mac.run("setup", "remove", "--force")).code).toBe(0);
    expect(serversIn(mac.codeSettings)).toEqual({});
  });
});

describe("the guide for agents", () => {
  it("states the rules and lists every command an agent uses, with its options", async () => {
    const ran = await machine().run("guide");
    expect(ran.code).toBe(0);
    expect(ran.stdout).toMatch(new RegExp(`^# things3 ${version.replaceAll(".", "\\.")}\n`, "u"));
    for (const command of commands) {
      const listed = ran.stdout.includes(`\nthings3 ${command.use}\n    ${command.summary}\n`);
      expect([command.name, listed]).toEqual([command.name, command.group !== "Agents"]);
    }
    expect(ran.stdout).toContain("\nthings3 add project <title>\n");
    expect(ran.stdout).toContain("      --when <when>");
    expect(ran.stdout).toContain("## Options of every command\n\n      --text");
    expect(ran.stdout).not.toContain("stands for");
  });

  it("says what things3 stands for when it is not on PATH", async () => {
    const launcher = {
      portable: ["npx", "-y", "@moond4rk/things3"],
      absolute: ["node", "things3.js"],
    };
    const ran = await machine({ launcher }).run("guide");
    expect(ran.stdout).toContain("Here `things3` stands for `npx -y @moond4rk/things3`.");
  });

  it("is where the installed skill sends an agent", () => {
    const stub = skillStub("npx -y @moond4rk/things3");
    expect(stub).toMatch(
      /^---\nname: things3\ndescription: .+\nmetadata:\n {2}things3-stub: "1"\n---\n/u,
    );
    expect(stub).toContain("Run `npx -y @moond4rk/things3 guide` and follow the guide it prints.");
  });
});
