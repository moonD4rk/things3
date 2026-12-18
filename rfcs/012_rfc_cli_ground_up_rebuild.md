# RFC 012: CLI Ground-Up Rebuild

Status: Specification (implemented in Go through v0.6.0; TypeScript port tracked in RFC 018) Author: @moond4rk Date: 2026-07-02 Supersedes: RFC 011 Revised: 2026-12-16 (TypeScript rewrite, RFC 018)

## Summary

This RFC specifies the `things3` command-line tool as rebuilt from the ground up. The surface before it (`list`, `todo`, `project`, `search` with matching-mode flags) was deleted outright and replaced by a command set modeled directly on the Things 3 macOS app: sidebar views become top-level commands, the app's two mutation shortcuts become two verbs, and every write is fused with database verification so scripts get a confirmable, addressable result that a pure URL-scheme tool cannot provide. RFC 011 proposed this direction; RFC 012 is the design as built, superseding it. Three ideas drive every decision below: the app is the north star, the quirks of the database and the URL scheme are absorbed so nothing leaks, and the design carries zero legacy.

The design shipped through v0.6.0 and was amended along the way: by RFC 013 (list pagination and the output envelope), RFC 014 (the `mcp` command), RFC 015 (target resolution), RFC 016 (app-faithful views and one row format), and RFC 017 (the complete edit surface). This revision states the amended contract in place and names the RFC behind each amendment. In the TypeScript rewrite of RFC 018 the CLI is kept in full: every command is ported (RFC 018 section 7, phase 4) as a thin layer over the same core as the MCP tools, it runs on either backend, and this RFC, with RFC 013, remains its specification.

## Design

### Principles

1. **The Things 3 app is the design north star.** Every command mirrors a sidebar item or an interaction verb. Someone who knows the app - human or agent - can guess the CLI. This is why views are top-level commands rather than `list <view>`, why scheduling and re-parenting are two separate verbs, and why text output groups items the way the app's list sections do.
2. **Digest the quirks of the database and the URL scheme; leak nothing.** The Things SQLite schema and URL scheme have inconsistent corners: packed binary dates, a Today-vs-Evening discriminator, non-cascading trash, fire-and-forget writes, and phantom repeat-template rows. The CLI absorbs all of them. Internal vocabulary (start buckets, `todayIndex`, deadline suppression, sync columns, auth tokens) never appears in help, output, or errors.
3. **Optimal design, zero legacy.** Project policy allows breaking changes, so the old commands are removed without a deprecation window. The only survivors are infrastructure rather than part of the model: the `version` and `completion` commands.

### Mapping the app to the CLI

The command names are not invented; they are read off the app. The mapping and its rationale:

| App concept | CLI surface | Why |
| --- | --- | --- |
| Sidebar views (Today, Inbox, Upcoming, Anytime, Someday, Logbook, Deadlines, Trash) | Top-level commands of the same name | Knowing the sidebar is knowing the commands; no `list` indirection between the user and a view |
| Cmd+S - When (a move in **time**) | `schedule <query> <when>` | The app gives scheduling its own shortcut, so the CLI gives it its own verb; `<when>` is a date or a bucket keyword, never a place |
| Cmd+Shift+M - Move (a move in **space**) | `move <query> --to <dest>` | Re-parenting into a project or area is spatial; a distinct app shortcut earns a distinct verb, keeping time and space from colliding on one flag |
| Quick Find | `show <query>` | One resolver across todos and projects: one hit renders a detail view, many render a list |
| App search | `search <query>` | Full-text listing semantics; an empty result is normal, not an error |
| New To-Do / New Project | `add "title"` / `add project "title"` | Creation verbs mirror the app's add menu |
| Complete / Cancel checkbox | `done` / `cancel` | Two outcomes the app draws differently ([x] vs [-]) map to two verbs |
| Reveal in app | `open [query \| view]` | Hands the item or a built-in list back to the GUI |
| Today / This Evening sections | Grouped text headers | Output grouping echoes the app's own list sections |

The time-verb / space-verb split is the load-bearing decision: because the app treats "when" and "where" as separate gestures, so does the CLI, and neither `schedule` nor `move` accepts the other's argument.

### Absorbing the quirks of the database and the URL scheme

Each schema or scheme irregularity is met with a specific countermeasure so it never reaches the user:

| Quirk | How it would leak | Countermeasure |
| --- | --- | --- |
| Fire-and-forget URL-scheme writes (no returned UUID, no acknowledgement) | Scripts cannot reference or confirm a write | Post-write verification poll against the database; created items are recovered by title and creation time |
| Packed calendar dates and clock times | Raw integers instead of dates | The core decodes them in one place, sentinel dates included (RFC 015); the CLI prints `YYYY-MM-DD` and `HH:MM` |
| `start` bucket enum (Inbox / Anytime / Someday) | Internal bucket vocabulary in output | Encoded inside the view queries; the words never appear in help or output |
| `startBucket` Today-vs-Evening discriminator and `todayIndex` ordering | Sync and sort columns surfacing | Read internally; Evening appears only as a "This Evening" section; the Today order is part of the view (RFC 016) |
| Deadline suppression of overdue items | A "suppressed" concept leaking into Today | Folded into the Today view's membership rule (RFC 016) and kept off every public surface |
| Non-cascading `trash` flag (own-row only) | Children of a trashed parent shown or hidden incorrectly | Live queries also hide the todos of a trashed project; `trash` lists trashed projects and the trashed todos whose project is not itself trashed, as the app does (RFC 016) |
| Phantom repeat templates and repeat instances | Ghost or duplicate todos | Templates are excluded from ordinary queries and listed once, at their next occurrence, in `upcoming` (RFC 013, RFC 016); a repeating item carries a read-only `repeats` marker and its rule in words (RFC 017); a write aimed at the series itself is refused (RFC 015) |
| Auth token stored in an internal settings table | The user forced to locate and pass a token | Read from the database automatically for every write |

This RFC first called these "the backend's quirks". RFC 018 now uses "backend" for the local and the cloud half of the rewrite, so this revision names what was meant: the Things database and the URL scheme. The database rows hold on both backends, because the cloud replica keeps the Things schema and its packed formats (RFC 019). The two URL-scheme rows, the fire-and-forget write and the auth token, belong to the local backend; the Backends section below says what takes their place in the cloud.

### Command surface

Commands are organized into four help groups, presented in this order. One uniform set of global flags applies to every command:

| Flag | Meaning |
| --- | --- |
| `--text` / `-j, --json` / `-y, --yaml` | Output format: three mutually exclusive switches, `--text` being the default. Combining two fails validation and exits 1. |
| `-n, --limit N` | Page size of a list; 0 = unlimited (RFC 013) |
| `--page`, `--all`, `--sort date\|created\|modified\|title`, `--desc`, `--tag` | List shaping (RFC 013) |
| `--db <path>` | Things database path; highest precedence over the `THINGSDB` environment variable and auto-discovery |

The list commands (every view, `projects`, `areas`, `tags`, `search`, and a multi-match `show`) honor the list flags; every other command accepts and ignores them, which is the deliberate price of one flag surface that looks the same everywhere. Write commands additionally accept `--dry-run` and `--no-verify`; `open` accepts only `--dry-run`. How a backend is selected is stated in the Backends section.

The format flag has a history. The rebuild first shipped a single `-o, --output text|json|yaml` enum, validated at parse time, with `-n` applied after the fetch as a plain cap. A later change replaced the enum with the three switches and promoted the list flags of RFC 013 to global flags.

| Group | Commands |
| --- | --- |
| Views | `today` (Today + This Evening), `inbox`, `upcoming` (`--days N`, 0 = all), `anytime`, `someday`, `logbook` (`--days N`, default 30, 0 = all), `deadlines` (`--days N`, 0 = all, keeps overdue), `trash` |
| Collections | `projects` (`--area <q>`, `--status incomplete\|completed\|canceled\|any`), `areas`, `tags` |
| Lookup | `show <query>`, `search <query>` |
| Actions | `add "title"` / `add project "title"`, `done <q>`, `cancel <q>`, `schedule <q> <when>`, `move <q> --to <dest>`, `edit <q>`, `open [<q>\|<view>]`, `mcp` |

What each view lists, and in what order, is defined by RFC 016; this RFC fixes the names and their place in the surface. On `projects`, `--status` defaults to `incomplete`; the rebuild first used `--all` to include closed projects, and RFC 017 gave that job to `--status` so that `--all` only lifts pagination, as on every other list.

`add` carries the full creation surface (`--notes`, `--when`, `--deadline`, `--reminder`, placement by `--project`, `--area`, or `--heading`, `--tags`, repeatable `--checklist`); `--project` and `--area` are mutually exclusive, and `--heading` names a heading of the `--project` it requires. `add project` mirrors it for projects (`--notes`, `--when`, `--deadline`, `--reminder`, `--tags`, `--area`, repeatable `--todos`; the tags and the reminder came with RFC 017). `edit` covers inspector-style attribute changes and deliberately omits `--when`, because scheduling is `schedule`'s job. Its surface is the complete one of RFC 017: `--title`; `--notes`, `--prepend-notes`, `--append-notes`, `--clear-notes`; `--deadline`, `--clear-deadline`; `--reminder`; `--tags`, `--add-tags`, `--clear-tags`; and for todos `--checklist`, `--prepend-checklist`, `--append-checklist` (each repeatable) and `--clear-checklist`. At least one of them is required. `schedule` accepts `--reminder` (RFC 017), which needs a day and is rejected with `anytime` or `someday`. `open` with no argument opens Today; the lists it opens by name are `inbox`, `today`, `upcoming`, `anytime`, `someday`, `logbook`, and `deadlines`; and `--search <text>` opens the app's full-text search instead of an item or a list (RFC 015). `mcp` serves the MCP tools over stdio; RFC 014 specifies it and its flags.

`--when` and `<when>` accept `today`, `tomorrow`, `evening`, `anytime`, `someday`, or `YYYY-MM-DD`; `--deadline` takes `YYYY-MM-DD` and `--reminder` takes `HH:MM`. Unknown input is an error, never silently ignored.

Every command sets a group and ships two or three realistic examples in its help, since agents learn the tool from `--help`. The retained `version` and `completion` commands are infrastructure, not part of the model.

### Query resolution

One resolver (`core/resolve`), the same one the MCP tools use, backs `show`, every write's target argument, and the `--project`/`--area`/`--heading`/`--to` destination flags. It matches in four tiers and stops at the first tier that produces any hit:

1. Exact UUID.
2. UUID prefix, requiring at least four characters so a short word cannot collide with the head of a UUID.
3. Exact title, case-insensitive.
4. Title substring.

Hits merge across todos and projects and are ranked stably: live items before trashed ones and repeating series, open items before closed, then todos before projects. This ranking is what lets the tool print an 8-character short UUID everywhere and accept it back as input, closing the round-trip gap that forced users to copy full UUIDs before. The resolution outcome is contract, not heuristic: a read (`show`) prints all matches and exits 0, while a write, and `open`, demands exactly one match - zero matches is a not-found error, and more than one is an ambiguity that prints candidates and refuses to execute.

RFC 015 amended what happens to the hits, and its rules are part of this contract:

- **The UUID tiers reach everything that exists**, trashed items and repeating series included, because `trash` and `upcoming` print their UUIDs and every UUID the tool prints must be one it accepts. The title tiers match live items only.
- **Several hits narrow before they are called ambiguous**: first to the live ones, then to the single open one, because a repeating task leaves a trail of completed copies under the same title. A narrowing that would leave nothing is skipped, so a lone completed match is still returned. When the narrowing leaves several, only those are reported as candidates.
- **A write needs an item that can be changed.** A trashed item or a repeating series resolves, but a write aimed at one stops with an explanation and exit 1. Reads and `open` are unaffected.

### Write-path fusion

Every action follows the same three phases: resolve, execute, verify. On the local backend, where the design originated and which this section describes, they fuse the read side (the database) with the write side (the URL scheme); the Backends section states what differs in the cloud.

1. **Resolve** the query to exactly one full UUID and type using the resolver above.
2. **Execute** the corresponding `things:///` URL through the scheme (`osascript` in the background, or the macOS `open` program in the foreground).
3. **Verify** by polling the database within a short budget (roughly two seconds, at a 150 ms interval, cancelable): `done`/`cancel` wait for the status to flip, `schedule`/`move`/`edit` wait for the modification timestamp to advance past the pre-write baseline or for the checklist to differ (RFC 017: Things leaves a todo's modification date alone when only its checklist changes), and `add` recovers the created item by exact title plus a creation-time guard so the new UUID can be reported back.

The pivotal rule is that **an unverified send is still success**. The URL scheme cannot acknowledge a write, so verification is best-effort: if the budget elapses, or several same-title items make the created one unidentifiable, the command reports "sent to Things, not yet confirmed" and exits 0, because the send itself succeeded. A `schedule`, `move`, or `edit` that changes nothing is reported the same way, because Things leaves the item untouched and there is nothing to observe; `done` and `cancel` are confirmed by the status itself and do not have the problem (RFC 017). `--dry-run` prints the `things:///` URL and executes nothing; `--no-verify` executes but skips the poll.

What an edit or a schedule means is decided in one place, `core/change`, which the MCP tools share (RFC 017): a field and its clear counterpart are mutually exclusive, a checklist change applies to todos only, and a reminder keeps the day the item already has, so it needs an item that has one. A rejected request exits 1 and nothing is sent.

Scope limits inherited from the scheme are stated plainly rather than faked: no delete, no move-to-Inbox (rejected with a message pointing at the app), checklist items replaced or added but never checked off or changed one by one (RFC 017; this RFC first said replace-only), repeating rules read-only, tags never created, and the auth token read from the database automatically.

### Output and exit-code contract

Text is the default, human format; `json` and `yaml` are the machine formats and always carry the same underlying fields. A text list row is a status mark, the 8-character UUID, and the title, with optional ` | date`, ` | @container`, ` | #tags`, and ` | repeats` suffixes (RFC 013 added the container segment). The mark's shape is the item's type, as in the app: square for a todo (`[ ]`, `[x]`, `[-]`), round for a project (`( )`, `(x)`, `(-)`). Every list prints that one row, so no list needs a type column; the `TYPE` column that cross-type lists (trash, multi-hit `show`, `search`) first carried was removed by RFC 016. Grouping and section headers (Today / This Evening, upcoming-by-date, anytime-by-container) are text-only sugar.

Machine output never changes shape with grouping. A list is always the `{items, total, page, pages}` envelope of RFC 013, which replaced the flat top-level array this RFC first specified: `items` is `[]` when empty, never `null`, and each element is a todo or a project led by a `type` discriminator instead of the list splitting into sections. Detail views, write results, and error objects stay bare objects. Write commands emit a structured result object.

Commands only return errors; one place renders them and sets the exit code. Text mode writes `Error: <message>` to stderr, followed for an ambiguity by a candidate table (short UUID, type, title) and a hint to rerun with one of the listed UUIDs. `--json` writes `{"error": "...", "candidates": [...]}` to stderr, and `--yaml` the same object as YAML; `candidates` is present only for an ambiguity.

Exit codes are enforced in tests and documented for scripting:

| Code | Meaning |
| --- | --- |
| 0 | Success, including empty listings and sent-but-unverified writes |
| 1 | Any error: bad flags, database failure, a zero-match lookup or write target, an unparseable `<when>` |
| 2 | Ambiguous write target: the query (or a destination) matched more than one item; candidates are printed and nothing is executed |

### JSON and YAML objects

`--json` and `--yaml` carry the full objects and ignore all text-only grouping. YAML mirrors JSON field for field. This contract was documented only in the Go CLI's README; it is recorded here so it survives the rewrite.

Every date and time is an RFC 3339 string. A date-only field (`start_date`, `deadline`) is midnight of that day in the clock's time zone (RFC 020 section 3), and `reminder` is a time of day carried on the zero date (`0000-01-01T09:30:00Z`). Optional fields are omitted when empty.

**Todo**

| Field | Type | Notes |
| --- | --- | --- |
| `uuid` | string | Things identifier |
| `title` | string |  |
| `status` | string | `incomplete`, `completed`, or `canceled` |
| `notes` | string | optional |
| `start` | string | `inbox`, `anytime`, or `someday` |
| `area_uuid`, `area_title` | string | area the todo belongs to, directly or through its project; optional |
| `project_uuid`, `project_title` | string | project the todo belongs to, directly or through its heading; optional |
| `heading_uuid`, `heading_title` | string | parent heading; optional |
| `tags` | array of string | optional |
| `checklist` | array of item | populated on a single-item `show` and on the todo a verified write returns; optional |
| `start_date` | string | scheduled date; optional |
| `deadline` | string | optional |
| `reminder` | string | time of day; optional |
| `created_at`, `modified_at` | string | microsecond precision |
| `completed_at`, `canceled_at` | string | optional |
| `trashed` | bool | omitted when false |
| `evening` | bool | true for This Evening items; optional |
| `repeating` | bool | belongs to a repeating series; optional |
| `template` | bool | the repeating series itself rather than one of its copies: read-only, with `start_date` holding the next occurrence; optional |
| `repeat` | object | how a repeating item recurs: `unit` (`day`, `week`, `month`, `year`), `every`, `after_completion`, `until`, `paused`, `ended`, and `summary` in words; optional |

**Project** is a todo without `project_*`, `heading_*`, `checklist`, and `evening`.

**List item** (every view, `projects`, `search`, a multi-match `show`): the full todo or project object, led by a `type` discriminator, `todo` or `project`. Lists are wrapped in the envelope of RFC 013.

**Write result**, printed by every action:

| Field | Type | Notes |
| --- | --- | --- |
| `action` | string | `add`, `done`, `cancel`, `schedule`, `move`, `edit`, `open` |
| `verified` | bool | whether the write was confirmed; always present |
| `dry_run` | bool | present and true only under `--dry-run` |
| `url` | string | the `things:///` URL; dry run on the local backend, and `open` |
| `type` | string | `todo` or `project`; optional |
| `todo` / `project` | object | the confirmed item on a verified write; optional |
| `uuid` | string | the affected item's identifier; optional |
| `message` | string | a note for the reader, for example why a send was not confirmed; optional |

On the cloud backend a dry run carries the commit payload instead of a URL. Its field is defined when RFC 021 is implemented.

### Backends

The CLI holds no rules of its own. It is a thin layer over the core the MCP tools use (RFC 018 section 4), so it runs on either backend of RFC 018, and a command behaves the same on both wherever both can do what is asked. What follows is the design for the port, stated to be consistent with RFC 021 and RFC 022.

- **Selection.** The backend is chosen as RFC 022 section 5 specifies: `THINGS_BACKEND` or `--backend`, defaulting to `local`.
- **Database flags.** `--db` and `THINGSDB` name the Things app's database, so they apply to the local backend.
- **Reads.** Every read first lets the backend become current (RFC 018 section 3): there is nothing to do locally, and the cloud backend syncs incrementally as RFC 019 section 6 specifies. The read model, the views, and resolution are the same on both (RFC 020).
- **Writes.** Locally a write is the URL-scheme call and the poll described above (RFC 022). On the cloud backend it is carried out as a history commit and confirmed by reading the commit back, which is deterministic and has no polling budget (RFC 021 section 4). `--no-verify` and the sent-but-unconfirmed outcome therefore apply to the local backend. Cloud writes sit behind the `THINGS_WRITES` switch, which is off by default (RFC 021 section 5).
- **`--dry-run`.** Prints the `things:///` URL on the local backend and the commit payload on the cloud backend (the core-level dry run of RFC 021). Nothing is executed on either.
- **A write that changes nothing.** On both backends the change is compared with the item's current state before anything is sent; when nothing would change, nothing is sent and the result says so (RFC 021 section 3, RFC 022 section 3). This removes the unconfirmed no-op described under write-path fusion.
- **`open`.** Opens the app on the local backend. On the cloud backend it runs nothing and prints the `things:///` link (RFC 022 section 4).
- **`mcp`.** Serves the MCP tools over stdio as today, on the chosen backend (RFC 022 section 5).
- **Limits.** In the first version the two backends can do nearly the same things, because RFC 021 limits cloud writes to the six existing kinds of write (RFC 022 section 6); the command surface above is the same on both. RFC 021 section 3 lists where a cloud write differs: a tag title that does not exist, for example, is rejected there, while the URL scheme drops it silently.

## Implementation Notes

- **Layering.** Views and lists come from `core/readmodel`. Resolution, the edit and schedule rules, and confirmation live in `core/resolve`, `core/change`, and `core/verify`, none of which depends on the command-line layer, and `core/tools` builds the MCP tools on the same modules (RFC 018 section 4). That independence makes them unit-testable against the fixture without a command harness. Verification takes an injectable clock so tests are deterministic and never wait on real time. The command-line framework for the port has not been chosen, and nothing in this RFC depends on one.
- **Errors and exit codes.** The root wires the four groups and the global flags. Command bodies return errors upward; one place renders an error in the selected format and sets the process exit code, so a failing command prints its error once and no usage text.
- **Shared bootstrap.** One wrapper selects and opens the backend (the local one honoring `--db` over `THINGSDB` over auto-discovery), runs the command body, and closes it, so no command manages that lifecycle itself. The shared write flags are attached in one place. Command bodies write to the output stream they are handed, never to the process's standard output directly.
- **What the CLI relies on.** The rebuild depended on a handful of read-side behaviors that keep the CLI honest, and the port needs the same from the core: a Today view that encapsulates its own membership rule, so deadline suppression never reaches a surface; `evening` and `repeating` on the items; identifier-prefix matching for projects as well as todos; a strict `<when>` parser that errors on garbage instead of silently ignoring it; literal substring matching on titles, so `%` and `_` in a query are not wildcards; and empty results that are empty lists, never null, so JSON is always `[]`. The order of each view is part of the view (RFC 016); this RFC first sorted the recency-ordered views (logbook, deadlines, upcoming) in the CLI.
- **Testing discipline.** Command tests run table-driven against the tracked fixture database via `--db`/`THINGSDB` and assert stdout, stderr, and exit code. Every test runs under a clock pinned to the fixture's reference instant, because the fixture holds absolute dates (RFC 015, RFC 020 section 3). Write paths are exercised only up to URL construction with `--dry-run`; no test runs `osascript` or the macOS `open` program, and none needs Things installed, so the suite is portable off macOS (RFC 022 section 7). A help audit test walks the command tree and asserts every non-hidden command has a capitalized short description, a non-empty example, and a group. End-to-end checks against a live Things app stay manual.
- **Removals.** `list`, `todo`, `project`, and the matching-mode flags (`--title`, `--search`, `--uuid`) are gone with no compatibility shim, consistent with the project's no-backward-compatibility policy. Their replacements are the top-level views and the unified `show`. The `-o, --output` enum that replaced the first `--json`/`--yaml` pair was itself replaced by the `--text`/`-j, --json`/`-y, --yaml` switches described above.
