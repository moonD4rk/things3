# CLAUDE.md

Guidance for Claude Code when working in this repository.

## What This Is

**things3** is two things in one repo, wired as separate Go modules via `go.work`:

- A Go **library** (repo root): read-only access to the Things 3 macOS SQLite database plus type-safe `things:///` URL-scheme building and execution. A port of Python `things.py` with full API parity.
- A **CLI** (`cmd/things3`): mirrors the app's sidebar views and interaction verbs on top of the library.
- An **MCP server** (`things3 mcp`, `cmd/things3/internal/mcpserver`): the same verbs exposed as Model Context Protocol tools over stdio for AI assistants, sharing the CLI's resolve/verify infrastructure. One brew-installed binary serves humans and models alike.

The single most important architectural fact: **reads and writes take different roads**. Reads query the SQLite database directly (`internal/database`). Writes can only go through the fire-and-forget URL scheme (`internal/scheme`) - there is no write access to the database, and the scheme's limits are hard boundaries, never worked around: no delete or trash, no move-to-Inbox, checklist items replaced or added but never edited one by one, repeating series read-only, tags never created, auth token auto-read from the DB.

## Commands

Run in both modules (repo root and `cmd/things3`):

```bash
go build ./... && go test ./...                    # Build and test
golangci-lint run                                  # Lint
gofumpt -l -w .                                    # Format (stricter than gofmt)
goimports -w -local github.com/moond4rk/things3 .  # Format imports
```

## Library Architecture

Core principles, in order of importance:

- **Single entry point**: `NewClient()` is the only public constructor (functional options via `ClientOption`). Everything hangs off `Client`.
- **Typed, copy-on-write query builders**: one builder per domain type (`Todos()`, `Projects()`, `Headings()`, `Areas()`, `Tags()`), no union Task type. Chainable filters clone the builder and return interfaces; terminals are `All`/`First`/`Count`. Generic sub-builders (`StatusFilter[T]`, `StartFilter[T]`, `DateFilter[T]`) keep filter chains type-safe.
- **Flat data model**: no nested items. Upward relationships come inline for free from SQL JOINs (`todo.ProjectTitle`, `todo.AreaTitle`); downward relationships are separate builder queries (`Todos().InProject(uuid)`).
- **Effective containers**: a todo reports where it lives, not what its row stores. The database leaves `project` and `area` NULL on a todo under a heading, and `area` NULL on anything inside a project; the read model resolves both (`internal/database/sql.go`), and `InProject`/`InArea` filter on the same expressions.
- **Scopes are opt-out**: queries return live items only. `IncludeTrashed()` lifts the trash exclusion (which also hides todos inside a trashed project), `IncludeTemplates()` the repeating-template exclusion; a lookup by UUID wants both.
- **Views live on Client and mean what the app means**: `Inbox`, `Today`, `Upcoming`, `Anytime`, `Someday`, `Logbook`, `Deadlines`, `Trash` each return `[]Item` (a todo or a project, since the app's lists mix them) with the membership and order of the app's own list. The rules were derived by diffing against the app through AppleScript (`tell application "Things3" to get id of to dos of list "Today"`); re-run that comparison before changing one. Membership rules that need an OR (`InToday`, `InUpcoming`) and the container predicates live in `internal/database` as `TaskFilter` fields; a view is a filter plus an order, never a builder trick.
- **Naming**: `With*` identity, `In*` relationship, `Has*` existence; enums type-prefixed (`StatusCompleted`, `StartInbox`).

Domain facts that are easy to get wrong:

- Enums map database integers: Status 0/2/3 = incomplete/canceled/completed; StartBucket 0/1/2 = inbox/anytime/someday.
- Things stores dates in custom binary formats (`year<<16 | month<<12 | day<<7`, packed time); all conversion is centralized in `internal/database/date.go` - never hand-roll it. The year field is open-ended, not 11 bits: 0001-01-01 means "unset" and 4001-01-01 means "decided per occurrence" (a repeating template's deadline). Neither sentinel is a date.
- Timestamps are fractional Unix seconds and decode at microsecond precision; write verification depends on it to tell two writes within the same second apart.
- "Today" comes from the client's clock (`WithClock`, `Client.Now`), never from SQLite's `now` or a bare `time.Now()`, so a pinned clock governs every relative filter and view.
- Repeating tasks: future occurrences are never materialized as rows. Only the template row (`rt1_recurrenceRule` set) exists, carrying the single next occurrence in `rt1_nextInstanceStartDate`. Normal queries exclude templates; `Upcoming()` opts them back in. A template's `StartDate` is always its next occurrence, and `Template` flags it. The rule itself (`rt1_recurrenceRule`) is an XML property list with two-letter keys, decoded in `internal/database/recurrence.go` and exposed as `Repeat` on the series and on every instance; its day and month offsets are zero-based.
- View rules that are easy to get wrong: a todo in a Someday project still has `start = 1` itself (Anytime hides it by its project); a Someday todo inside a project is not in the Someday list; the Logbook and the Trash fold a closed or trashed project's todos into the project's row; Upcoming files an unscheduled item under its deadline and lists series without a next occurrence last; the default order is the sidebar's (area, project, heading, index).

## CLI Architecture (cmd/things3)

Cobra with factory functions (`NewXxxCmd()`, registered explicitly in `NewRootCmd()`; no `init()` except the pinned `version.go` - do not touch it). Four command groups: **Views** (`today`, `inbox`, `upcoming`, `anytime`, `someday`, `logbook`, `deadlines`, `trash`), **Collections** (`projects`, `areas`, `tags`), **Lookup** (`show`, `search`), **Actions** (`add`, `done`, `cancel`, `schedule`, `move`, `edit`, `open`, `mcp`).

### One uniform global flag surface

All flags are persistent on root; every command shows the same surface, non-list commands accept-and-ignore the list flags (deliberate trade-off):

- Format: `--text` (default) / `-j, --json` / `-y, --yaml`, mutually exclusive booleans
- List shaping: `-n` (page size), `--page`, `--all`, `--sort date|created|modified|title`, `--desc`, `--tag`
- `--db <path>` overrides discovery (precedence: `--db` > `THINGSDB` env > auto)

Every list of todos and projects goes through one pipeline (`outputItems`): fetch -> tag-filter -> sort -> paginate, default page size 10 in every format. A text row marks its type by shape, as the app does (`[ ]` todo, `( )` project), so no list needs a type column; in `json`/`yaml` every item leads with `type`. Text prints a pagination footer; `json`/`yaml` lists are a self-describing envelope `{items, total, page, pages}` where `items` is always `[]`, never `null`. Detail views, write results, and stderr error objects stay bare. Write commands add `--dry-run` (print URL, do not execute) and `--no-verify`.

### Resolve -> execute -> verify

Every action follows `runWrite` (`write.go`): resolve the target, execute the URL scheme, poll the database to confirm. Three cobra-free internal packages carry the logic and are candidates for promotion into the library:

- `internal/resolve`: tiered matching - exact UUID -> UUID prefix (>= 4 chars) -> exact title -> title substring. Several matches narrow to the live ones, then to the single open one (`PreferOpen`; reopening uses `PreferClosed`), because a repeating task leaves same-titled completed copies behind. The UUID tiers reach trashed items and repeating templates so every 8-char UUID the CLI prints is a valid query; `ResolveTarget` then refuses those two for writes (`ReadOnlyError`), since the URL scheme cannot modify them.
- `internal/change`: what an edit or a schedule means. The CLI flags and the MCP parameters each map onto a `change.Edit` or `change.Schedule`, and `Apply` builds the update, so both surfaces share one set of rules (a field and its clear counterpart are exclusive, a checklist is todo-only, a reminder re-sends the day the item already has). Add a write rule here, never in a command or a tool handler.
- `internal/verify`: polls the DB (2s budget, injectable clock) to confirm a fire-and-forget write landed. A schedule, move, or edit is confirmed by a change against the resolved target: an advanced `ModifiedAt`, or a different checklist, because Things leaves a todo's modification date alone when only its checklist changes (`ResolveTarget` loads the checklist for that reason). Such a write that changes nothing is indistinguishable from a dropped one and reports unverified; `done` and `cancel` are verified by the status itself and do not have the problem.

### Exit-code contract

- **0** - success, including empty lists and sent-but-unconfirmed writes
- **1** - any error (bad flags, DB failure, not found, unparseable input)
- **2** - ambiguous target: candidates printed with a UUID-targeting hint, nothing executed

Commands only return errors; `main.go` owns rendering (`RenderError`, format-aware: JSON errors go to stderr as `{"error", "candidates"}`) and `os.Exit`. Wrap DB command bodies with `withClient` (never open/close the client inline); write through `cmd.OutOrStdout()`; set `GroupID` and a realistic `Example` on every command.

### MCP server (`mcp` command, `internal/mcpserver`)

`things3 mcp` serves a stdio Model Context Protocol server (RFC 014): thirteen verb-shaped tools mirroring the CLI (six read, six write, `open`) built on the same `internal/resolve` and `internal/verify`. The `mcpserver` package is cobra-free and owns the tool handlers, JSON-Schema registration (enum injection for named string types), pagination, and library-to-MCP conversion; `cmd/mcp.go` is a thin wrapper that builds the client via `withClient` and runs the server (`--read-only`, `--log-level`). Pagination defaults to 20 (max 100) in the same `{items, total, page, pages}` envelope. Domain failures ride the output envelope as a structured `ToolError` (`invalid_input`/`not_found`/`ambiguous`/`execution_failed`); Go errors (hence MCP `isError`) are reserved for transport failures. `--read-only` registers only the read tools (write tools and `open` are never registered). One long-lived client serves the whole session: reads run concurrently, writes serialize under a mutex. Both stdin EOF and SIGINT/SIGTERM exit 0. Logs are `slog` to stderr; stdout is the protocol.

## Development Workflow

1. **Design first**: significant changes start as an RFC in `rfcs/NNN_snake_case_title.md` (header: Status/Author/Date; sections: Summary, Design, Implementation Notes). Current specs: RFC 009 (library query/model), RFC 012 (CLI) as amended by RFC 013 (list pagination, output envelope), RFC 014 (MCP server, implemented), RFC 015 (read model and target resolution corrections, implemented), RFC 016 (app-faithful views, implemented), RFC 017 (repeating rules and the complete edit surface, implemented).
2. **Implement library before CLI** when a change spans both; keep the CLI a thin consumer.
3. **Verify in both modules**: `go build`, `go test`, `golangci-lint run`, `gofumpt` before finishing.
4. **Sync docs**: `README.md` and `cmd/things3/README.md` must match implemented behavior. Release notes use Library and CLI bullet sections with PR references.

House rules for every artifact: English only, no emoji, no local machine paths. Backward compatibility is a non-goal - remove or redesign, never deprecate.

## Testing

- Table-driven throughout; integration tests run against the fixture in `testdata/` via `thingstest.DatabasePath(t)` with `t.Setenv("THINGSDB", ...)` or `--db`.
- **Every fixture client is pinned to `thingstest.Now`** (`WithClock`; the CLI tests set the package-level `clock` in `TestMain`). The fixture holds absolute dates, so a test on the system clock breaks the day one of them passes. Never compare fixture data against `time.Now()`.
- **Action-command tests never execute osascript**: they assert `--dry-run` URLs and error paths only. No test requires Things to be installed; resolve/verify are covered directly against the fixture. MCP write-tool tests do the same through an injected `Execute` recorder; protocol concerns (schema/enum enforcement, structured content, read-only tool listing) and the verified-write path run over an in-memory MCP transport, the latter by bumping fixture timestamps.
- **Golden files**: `TestGolden` (`internal/mcpserver`) records every tool's answer over a fixed call matrix into `testdata/golden/`, the record the TypeScript rewrite replays, and fails when one drifts; after an intended change rerun it with `-update`. Its `TestMain` pins the whole package to `America/New_York`, so those tests read the same on every machine.
- Every exported identifier gets a doc comment starting with its name. Real end-to-end write verification is manual, against a live Things app.

## Reference

- Python origin: https://github.com/thingsapi/things.py
