# RFC 023: The CLI on Both Backends

Status: Implemented Author: @moonD4rk Date: 2026-12-17

## Summary

Phase 4 of RFC 018 ports the `things3` command line. RFC 012 and RFC 013 remain its specification: the same commands, grouped as Views, Collections, Lookup, and Actions, the same flags, the same text rows, list envelope, pagination, sorting, and tag filter, and the same exit codes. What is new is that every command runs on either backend, so the command line reads and writes a Things account from any machine with Node, and that the command line is a thin layer over the core the MCP tools already use: views, resolution, and the write tools' parsing and rules are shared, not repeated.

## Design

### 1. One core, two surfaces

- Reads call the read model and its views (RFC 020) directly: the views, `projects`, `areas`, `tags`, `show`, and `search` select exactly what the tools select. The list pipeline of RFC 013 (filter by `--tag`, sort by `--sort`, then paginate) runs on top, in the command line only.
- Writes run the write tools' actions: the same parsing of `when`, dates, and times, the same resolution of targets and destinations, the same rules and errors, handed to the backend's writer. A command adds only the checks its flags imply, such as `--heading` requiring `--project`, worded for the command line.
- `show` is the tools' `get`: a project brings its open to-dos, a to-do its checklist.
- `mcp` serves the tools over stdio, as before, on the backend the global flags select.

### 2. Selecting a backend

`--backend local|cloud` and `--replica PATH` join `--db PATH` as global flags, with the environment variables of RFC 019 and RFC 022 as fallbacks: `THINGS_BACKEND`, `THINGS_REPLICA`, `THINGSDB`. On the cloud backend each command syncs the replica first, so a command line sees the account as it is now; writes need `THINGS_WRITES=1`, as the MCP server does.

### 3. Dry runs and verification

`--dry-run` renders a write without sending it, on both backends: the `things:///` URL locally, the commit (RFC 021) in the cloud, printed as JSON. A dry run needs no `THINGS_WRITES`, because it sends nothing. `--no-verify` sends without reading the change back. A writer takes the mode when it is built: `preview`, `send`, or `verify`, the default.

### 4. Output

- Text output is unchanged: the rows `STATUS UUID TITLE | date | @container | #tags | repeats`, the grouped views, the detail of `show`, and the footer of a paged list.
- JSON and YAML keep the envelope of RFC 013 (`items`, `total`, `page`, `pages`), but an item now has the shape the MCP tools report (RFC 014), with dates as `YYYY-MM-DD` and the project, area, and heading as references. The Go version printed the Go library's structures, and that library is not ported (RFC 018). One shape for both surfaces means a script and an agent read the same thing.
- A write reports `action`, `verified`, the `item` as it stands, and a `message`; a dry run reports `dry_run` with `url` or `commit`. In text, as in Go, a dry run prints the link or the commit alone, a confirmed write prints its verb and the item's row, and an unconfirmed one says it was sent and not yet confirmed, with a caveat on standard error only when the caveat adds something.
- Errors go to standard error: `Error: ...` in text, `{"error": ..., "candidates": [...]}` in JSON. An ambiguous query exits 2 and lists its candidates; any other failure exits 1, a usage error included, worded as Cobra worded it (an unknown command or stray argument, a wrong number of arguments, conflicting or missing flags).

### 5. Parsing

Node's `util.parseArgs` parses the flags, under a small declarative command table that also renders help in Cobra's layout and the completion scripts for bash, zsh, and fish. No dependency is added. The command line is first rewritten into the one form `parseArgs` reads, so that every form pflag accepted still works: `--flag value` and `--flag=value`, `-n3`, `-n=3`, and `-jn 3`, `--all=true` and `--all=false`, and a value that begins with a dash. pflag's reading of a repeatable flag is kept too: a lone empty value is no value. Usage errors keep pflag's and Cobra's words, including Cobra's suggestion of a command close to an unknown one.

## Implementation Notes

- The command line lives in `src/runtime/node/cli/`: `parse.ts` (the table and the parser), `context.ts` (the call and the global flags), `reads.ts`, `writes.ts`, `open.ts`, and `mcp.ts` (the commands), `list.ts` (the pipeline), `render.ts` (rows, details, YAML, errors), and `completion.ts`. `main.ts` builds the environment: streams, the backends, and the stdio server.
- The Go tests of `cmd/things3/cmd` are ported over the fixture database with the clock of the golden files, so counts and orders are checked against the same data.
- `version` printed the package version until Amendment 1 replaced the command with `-v, --version`; the Go build stamped a commit and a date, which a release of the Node build can add.
- As built: every test of the Go command package is ported to `cli.test.ts`, run over a copy of the fixture with the Go tests' clock, and `cloud.test.ts` runs the commands against a fake Things Cloud. Tests that read Go structures read the tools' item shape instead; tests that took today from the system clock take it from the model's clock; the test of Go's shutdown helper is covered by the stdio test of `main.test.ts`.
- As built: `edit --notes ""` clears the notes, as the Go command did, although the tools read an empty `notes` as unset; `--notes` with `--clear-notes` is refused whatever the value.
- As built: a dry run on the cloud that finds the item already as asked says so and shows the item, since the comparison that skips such a write runs before the commit is rendered. Locally the link is printed as before, without a comparison, as in Go.
- As built: the completion scripts are generated whole from the command table, so a shell completes commands, flags, and the values of flags with a fixed set (`--backend`, `--sort`, `--status`, `--when`, `--log-level`) or a path (`--db`, `--replica`) without calling back into the program. Cobra's scripts called the binary for every completion; the static ones cannot complete titles or UUIDs, which Cobra's did not either.

## Amendment 1: A Node Command Line (2026-12-17)

The port reproduced the Go command line word for word, so that the ported Go tests could prove the two equal. They did, and what only imitated Cobra and pflag now goes. This amendment replaces section 5 and the reference to Cobra's wording in section 4.

- Kept: the commands and their groups, every flag name and short form, the text, JSON, and YAML output, the error envelope, and the exit codes: 2 for an ambiguous query, 1 for any other failure.
- Parsing: `util.parseArgs` reads the tokens leniently and the command line words what it finds: an unknown option, with a close one suggested; a missing value; a value given to a switch; a value that is not a whole number. A value follows its flag or an `=`, short switches group (`-jn 3`, `-n3`), and a value that starts with a dash is still a value. pflag's `--all=false` and `-n=3` are gone, and so is its rule that a lone empty value is none: empty values of a repeatable flag are ignored.
- Usage errors read `things3 show expects 1 argument, got 0; usage: things3 show <query> [options]`, `things3 move needs --to`, `--json and --yaml cannot be used together`, and `unknown command "todya"; did you mean "today"?`. Flags that exclude each other are checked in the order the command declares them.
- Help takes the layout common to Node command lines: the description, a `Usage:` line, the command groups, the examples, then the options in the order they are declared, with value names (`--limit <n>`, `--db <path>`, `--to <destination>`) and defaults (`(default: 30)`). Switches carry no `[=true|false]`.
- `-v, --version` prints the bare version, as Node tools do, and replaces the `version` command. `help <command>` remains another way to ask for a command's help, and an unknown topic is an unknown command.
- A flag that was not given reads as `undefined`, not as an empty string or zero.
- A command declares its flags as a record keyed by name, and `command()` types its run by them: reading a flag the command does not declare, or reading it as the wrong kind, fails to compile.
