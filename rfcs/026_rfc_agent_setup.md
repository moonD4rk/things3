# RFC 026: Agent Setup

Status: Implemented Author: @moonD4rk Date: 2026-12-18

## Summary

Installing things3 into an AI agent took a person who read the README: install the package, find the agent's configuration, and write the right command into it. This RFC makes the install something an agent can do for its user in two steps, and something a person can do with one command.

- `things3 setup` registers the MCP server and installs a skill in each agent it finds on the machine. `things3 setup status` and `things3 setup remove` report and undo it.
- `things3 guide` prints the guide an agent reads before it uses the command line. The installed skill is a stub that sends the agent there, so the guide always describes the installed version.
- `INSTALL.md` at the root of the repository is written for an agent: a user pastes one sentence that points at it, and the agent installs things3, runs `things3 setup`, and checks the result.

## Design

### 1. What setup installs

Two parts, each optional with `--only mcp` or `--only skill`:

- **The MCP server**: an entry named `things3` that starts `things3 mcp`, with the global `--backend`, `--db`, and `--replica` options and `--read-only` passed on to it.
- **The skill**: a `SKILL.md` of a dozen lines whose body says to run `things3 guide`. An agent loads one line of description until it needs Things, then reads the guide, which tells it to prefer the MCP tools when the session has them.

Setup stores no credentials. For the cloud backend it registers `--backend cloud` and says which variables the server reads from its environment.

### 2. Agents

| Agent | Found when | MCP server | Skill |
| --- | --- | --- | --- |
| Claude Code | `claude` is on PATH, or its folder exists (`CLAUDE_CONFIG_DIR`, else `~/.claude`) | `claude mcp add --scope user`, read back from `.claude.json` | `skills/things3/SKILL.md` in its folder |
| Claude Desktop | Its folder exists: `~/Library/Application Support/Claude` on macOS, `%APPDATA%\Claude` on Windows | The `mcpServers` object of `claude_desktop_config.json` | Not supported: the app takes skills through its own settings |

- Claude Code's settings file is large and rewritten by Claude Code itself, so setup changes it only through `claude`, and reads it only to report.
- Claude Desktop's file is rewritten in place of the old one in one rename, with every other key kept and the file's mode preserved, since it may hold the secrets of other servers.
- Without `--agent`, setup acts on every agent it finds and lists the others as not found. An agent named with `--agent` must be there.
- Other clients are out of scope until their configuration can be checked on a machine that has them. `INSTALL.md` tells an agent that setup does not know how to register `things3 mcp` itself.

### 3. The launcher

What setup registers must start the same things3 again, from a client that may not share the shell's PATH.

- A things3 run by `npx` lives in a cache npm may clear, so it is registered as `npx -y @moond4rk/things3`.
- Otherwise the full form is the Node executable and the script. Node reports its executable with links resolved, which for Homebrew and version managers is a path an upgrade removes, so the `node` on PATH is preferred when it is the same file. The script is taken as the command line named it, which keeps Homebrew's stable link.
- Claude Code, started from a shell, gets the bare name `things3` when PATH leads to this script. Claude Desktop always gets the full form.
- On Windows the name on PATH is a batch file that a client cannot start, so both get the full form.

### 4. Never replacing what setup did not write

A machine may already have an entry named `things3`: a wrapper script, or a remote server.

- An entry is things3's own when it runs the `mcp` command of a program named `things3`, whatever its flags. Setup updates such an entry freely, which is how a rerun changes the options or repairs a path that an upgrade removed.
- Any other entry is foreign. Setup and remove leave it, report it as skipped, and exit 1; `--force` replaces or removes it.
- A skill file is setup's own when it carries the stub's marker.
- On Claude Desktop an update keeps what else the entry holds, such as an `env` the user added for the cloud backend.

A record of what setup wrote, kept beside the replica, would tell its own entries apart exactly. It was left out: recognizing them by what they run needs no state and covers the entries the README has always documented.

### 5. Reports

- A part is `missing`, `installed`, `broken` (its own, with a program that no longer exists), `foreign`, `unsupported`, or `unavailable`.
- Setup and remove add what they did: `added`, `updated`, `replaced`, `removed`, `skipped`, or `failed`. One part failing does not stop the others; the command then exits 1 and names each failure.
- `--dry-run` reports what would be done and does nothing. `--json` and `--yaml` print the same report as data.

### 6. The guide

`things3 guide` prints the rules of the command line (how to name an item, exit codes, paging, dry runs, what no command can do, how the cloud backend gets its credentials), then every command of the Views, Collections, Lookup, and Actions groups with its options, generated from the command table. The root help gains an Agents group for `mcp`, `setup`, and `guide`.

## Implementation Notes

- `src/runtime/node/cli/setup.ts` holds the agents and the three commands, `guide.ts` the guide and the skill stub, and `src/runtime/node/launcher.ts` the launcher. The command line reaches the machine through `Host` (`host.ts`): the home folder, the environment, PATH, and a way to run a program. Tests give it a temporary home and a stand-in for `claude`.
- Verified with Claude Code 2.1.352 in an isolated home (`HOME` and `CLAUDE_CONFIG_DIR` pointed at a temporary folder): add, rerun, status, and remove. `claude mcp add` refuses a name that exists, so an update removes the entry first.
- Not verified: Windows, where the tests cover the paths and the launcher but no agent was run.
- Open: Codex and other agents that read `~/.agents/skills`; a Claude Code plugin, so that the install needs no terminal.
