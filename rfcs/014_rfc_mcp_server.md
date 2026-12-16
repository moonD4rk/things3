# RFC 014: MCP Server as a CLI Subcommand

Status: Specification (implemented in Go through v0.6.0; TypeScript port tracked in RFC 018) Author: @moonD4rk Date: 2026-07-03 Revised: 2026-12-16 (TypeScript rewrite, RFC 018)

## Summary

things3 exposes Things 3 to AI assistants as a Model Context Protocol server. It replaces the experimental `things3-mcp-server` repository (to be archived), and its tool surface is a clean-slate design that mirrors the rebuilt CLI's verbs instead of inheriting the old server's entity/method taxonomy. The thirteen tools are defined once and served on both backends of RFC 018. On a Mac the `things3 mcp` subcommand serves them over stdio, so one installed command serves both humans and AI assistants; an MCP client configures it as `{"command": "things3", "args": ["mcp"]}`. The cloud backend serves the same definitions over Streamable HTTP from a Cloudflare Worker. Reads run on the read model's filters and views (RFC 020); writes run resolve -> execute -> verify on the same infrastructure as the CLI, where execute is a URL-scheme call on the local backend (RFC 022) and a Things Cloud commit on the cloud backend (RFC 021).

## Design

### Why in-repo, why from scratch

The old server could not be carried forward: it was written against a library API that the rebuild of this project removed. Beyond that, it lacked exactly what this repo has since built: writes were fire-and-forget with no database verification, ids had to be exact UUIDs (no fuzzy resolution), there were zero tests, no configuration surface (`--db`, read-only), two inconsistent error contracts, no enum constraints in tool schemas, and malformed dates were silently dropped. Building the server inside this repo lets the MCP layer consume target resolution, the edit and schedule rules, and write confirmation unchanged (`core/resolve`, `core/change`, `core/verify`), share them with the CLI, and ship as a subcommand of the command the CLI installs, with no packaging of its own.

The same reasoning carries the rewrite. The tools are defined once, in `core/tools`, against the contract every backend provides (RFC 018 section 3), so the local and the cloud backend cannot grow two tool sets (RFC 022 section 6).

The old server's tool taxonomy (entity tools with a `method` discriminator: `todo_read`, `todo_write`, ...) is deliberately discarded, not just reimplemented. Only its result vocabulary (`success`/`message`/`hint`) and backlog ideas (`append_notes`, `add_tags`, `clear_deadline`, reminder support) survive, folded into v1.

### Placement

- `core/tools`: the tool definitions, written against the official MCP TypeScript SDK (`@modelcontextprotocol/server`) and free of platform imports, like `core/resolve` and `core/verify`, so handlers can be unit tested directly. It owns the MCP tool handlers, input/output shapes, schema registration, pagination math, and conversion from the read model. A handler reaches a backend only through the contract of RFC 018 section 3: a `SqlDatabase` holding the Things schema, a step that makes it current before a read, a way to carry out a change, a way to open an item, and a list of what the backend can do.
- `runtime/node`: a thin entry. `things3 mcp` builds the backend chosen by `THINGS_BACKEND` or `--backend` (default `local`) and serves the definitions over stdio (RFC 022 section 5).
- `runtime/cloudflare`: the Worker entry is stateless. It builds the MCP server per request with `createMcpHandler` from the Agents SDK and serves it over Streamable HTTP; each tool calls a method on the Durable Object that owns the account's replica (RFC 018 section 4).

MCP output shapes are owned by `core/tools`, not shared with the CLI's rendering shapes. The pagination envelope semantics (`items`/`total`/`page`/`pages`) are kept identical to the CLI contract by tests, not by code coupling: the math is trivial and the two layers serve different consumers (display vs. protocol).

### Tool surface: verb-shaped, mirroring the CLI

RFC 012's pivotal rule was "knowing the sidebar is knowing the commands". This RFC extends it: knowing the CLI is knowing the MCP tools. Each tool is one verb with one small, single-purpose schema; views and attributes are parameters. Thirteen tools, defined once for both backends:

| Tool | Kind | Parameters (all optional unless noted) | CLI counterpart |
| --- | --- | --- | --- |
| `list_todos` | read | `view` (required enum: `inbox`, `today`, `upcoming`, `anytime`, `someday`, `logbook`, `deadlines`, `trash`), `project`, `area`, `tag`, `days` (upcoming/logbook/deadlines only), `limit`, `page` | the eight view commands |
| `list_projects` | read | `area`, `tag`, `status` (enum, default `incomplete`), `limit`, `page` | `projects` |
| `list_areas` | read | `limit`, `page` | `areas` |
| `list_tags` | read | `limit`, `page` | `tags` |
| `search` | read | `query` (required), `type` (enum: `todo`, `project`, `any`; default `any`), `status`, `tag`, `limit`, `page` | `search` |
| `get` | read | `id` (required; UUID, 4+ char prefix, or title) | `show <query>` |
| `add_todo` | write | `title` (required), `notes`, `when`, `deadline`, `reminder`, `tags`, `checklist`, `project`, `area`, `heading` | `add` |
| `add_project` | write | `title` (required), `notes`, `when`, `deadline`, `tags`, `area`, `todos` | `add project` |
| `complete` | write | `target` (required), `status` (required enum: `completed`, `canceled`, `incomplete`) | `done` / `cancel` |
| `schedule` | write | `target` (required), `when` (required) | `schedule` |
| `move` | write | `target` (required), `to` (required; project or area) | `move` |
| `edit` | write | `target` (required), plus at least one of: `title`, `notes`, `append_notes`, `deadline`, `clear_deadline`, `reminder`, `tags`, `add_tags` | `edit` |
| `open` | nav | exactly one of `target`, `view` (enum as `list_todos` plus `projects`), `query` | `open` |

The table is the surface as first specified. Later RFCs amend it without changing its shape: RFC 015 (sections 5 and 6) corrects target resolution and `open`'s `query`, RFC 016 makes `list_todos` list projects where the app does, and RFC 017 (section 2) completes the parameters of `edit` and adds `reminder` to `schedule`.

Notes on the shape:

- `view` is a parameter of `list_todos`, not thirteen separate view tools: the view is data, the verb is the tool. This keeps the selection space small without the old design's double dispatch (entity plus method).
- `get` is Quick Find: fuzzy resolution across todos and projects; a todo answer includes its checklist, a project answer nests its incomplete todos and headings. Because project detail carries headings, no dedicated heading tool is needed (`add_todo.heading` names one within the destination project).
- `complete` folds done/cancel/reopen into one status enum; `incomplete` reopens.
- `open` is the only tool that touches the app UI; `get` never does. The old server's `show` conflated the two names; here lookup is `get` and navigation is `open`, exactly like the CLI. Its `view` enum is the navigable `list_todos` views plus `projects`, minus `trash`: the URL scheme exposes no trash list id, so trash is not a navigation target.
- `open` is registered on both backends with a different effect on each (RFC 022 section 4). It builds a `things:///` URL and returns it in the result. The local backend runs the URL, so the app comes forward showing the item (`{ url, opened: true }`). The cloud backend runs nothing and returns the link (`{ url, opened: false }`); the URL scheme exists on iPhone and iPad as well as on the Mac, so a client on any of the user's devices can follow it into the app. The tool description says which of the two a caller will get.
- The views mirror the CLI verbatim: `today` and `upcoming` are the read model's Today and Upcoming views (RFC 016), so `upcoming` includes repeating tasks at their next occurrence; `logbook` sorts by stop time descending and defaults to the last 30 days, `deadlines` by deadline ascending.

Cross-cutting behavior:

- Pagination on every list/search tool: `limit` and 1-based `page`, returning the `{items, total, page, pages}` envelope. `limit` carries machine-readable schema bounds (default 20, maximum 100) that are applied and validated at the schema level, so an omitted `limit` is stamped to 20 and an over-cap value is rejected before the handler runs rather than silently clamped. No floor is stamped: a non-positive `limit` or `page` still falls back to the default page, because zero is a common shorthand for "no cap" and answering it beats failing it. There is deliberately no unlimited mode: MCP output lands in a model context window. An out-of-range page returns empty `items` with intact metadata. The default is 20 rather than the CLI's 10 because a tool round trip costs more than a terminal keystroke.
- Fuzzy resolution wherever an id is accepted (`id`, `target`, `to`, `project`, `area`, `heading`): exact UUID, then UUID prefix of 4+ characters, then exact title, then title substring, narrowed by the parameter's entity type before the one-match decision (a `move.to` matching one project and one todo is not ambiguous). Ambiguity returns up to 10 full-UUID candidates plus a hint to retry with a UUID.
- Strict input parsing: invalid `when`, `deadline`, or `reminder` values produce a structured `invalid_input` error before anything executes. Nothing is silently dropped.
- Verified writes: every write result carries `verified: true|false`, and how a write is confirmed depends on the backend. On the local backend the URL scheme is fire and forget, so after executing it the handler polls the database through `core/verify` (RFC 022 section 3): an add tool is confirmed when the new todo or project appears, `complete` by the status itself, and `schedule`/`move`/`edit` by a change against the resolved target. An unconfirmed send is still `success: true` with an explanatory message, matching the CLI's exit-0 semantics. On the cloud backend a commit returns the new head; the service syncs to that head, reads the item back from the replica, and compares it with the intended state, so `verified` keeps its meaning without a polling budget (RFC 021 section 4). Execute-plus-verify pairs are serialized so concurrent tool calls cannot cross-confirm same-title creates: the local server lets one write run at a time, and the Durable Object handles one event at a time (RFC 018 section 4).
- Schema-level validation: every constrained field (`view`, `status`, `type`) is a real JSON Schema enum in the tool's input schema, so invalid values are rejected before a handler runs. The enums are the same on both backends (RFC 020 section 4).

Item shape: one unified `Item` shape for todos and projects (type-discriminated), dates as `YYYY-MM-DD` strings, reminder as `HH:MM`, full UUIDs, inline `project`/`area`/`heading` titles and UUIDs, `evening` and `repeating` flags; separate small shapes for areas and tags.

Inherited URL-scheme limits apply unchanged on the local backend and are stated in tool descriptions rather than worked around: no delete or trash, no move to Inbox, checklist is replace-only, repeating rules are read-only (a write targeting a repeating template sends and then reports `verified: false`; documented, not pre-blocked, because the repeating flag also marks writable instances), and unknown tags are silently ignored by Things. Two of these were corrected later: RFC 015 section 5 refuses a write to a repeating template or a trashed item with `invalid_input` before anything is sent, and RFC 017 section 2 restates the checklist limit as items that can be replaced, prepended, or appended but not checked off or changed one by one.

The cloud backend is not bound by the URL scheme, but its first version keeps the same six write tools and nearly the same abilities (RFC 021 section 3, RFC 022 section 6): recurrence stays read-only, trashed items and repeating templates are still refused as write targets, and trash, move to Inbox, and single checklist items wait for the tool surface review. One outcome differs: a tag title that does not exist is an `invalid_input` error there, where the URL scheme drops it silently. So that a model is told the limits that actually apply, the server instructions are generated from the backend's list of abilities, and a call that asks for something the backend cannot do answers `invalid_input` with the reason before anything is sent (RFC 022 section 6).

### Token efficiency

MCP output lands in a model context window, and early use showed models defaulting to the maximum `limit` with no date filter, so a plain "what did I finish" pulled the entire logbook. Four measures keep a typical answer small without hiding data:

- Schema-enforced pagination (above): `limit` carries `default` and `maximum` as real JSON Schema keywords, so the model reads the true cap and schema validation enforces it, replacing a silent server-side clamp the model never saw.
- A `days` window on the three date-ordered views (`upcoming`, `logbook`, `deadlines`), whose default result is otherwise unbounded in time. `logbook` defaults to the last 30 days (mirroring the CLI); `0` means all history; the other two default to no window. `days` on any other view is a structured `invalid_input`, rejected before any fetch touches the database.
- Notes truncation: list and search items cap `notes` at 200 characters (counted in Unicode code points, never splitting one) and set `notes_truncated`; `get` returns the full note, so nothing is lost, only deferred to the detail call.
- `--max-limit` (see configuration): the operator can lower the session's page-size cap further, and can only tighten it.

Two structural rules back these up. Project and area scoping is heading-aware: a todo counts as in a project when it sits directly in it or under one of its headings, and scoping tests the effective containers an item reports (RFC 015 section 1), so a scoped list never misses a todo under a heading. The `days` window is measured on the date each view is ordered by: the stop date for `logbook`, the deadline for `deadlines`, and for `upcoming` the day an item is filed under. As first built, scoping and the first two windows were pushed into per-view SQL while the composed views (`today`, `upcoming`) were materialized and then filtered. RFC 016 section 3 replaced those recipes: every view is fetched from the read model as the app's list, the Logbook takes its window as a parameter because it is the one view that grows without bound, and scoping, tag filtering, and the other windows are applied to the fetched list, so `upcoming`'s window can never break the merge of scheduled items and repeating series.

### Error contract

One convention for all tools. Domain failures return the tool's normal output envelope with `success: false` and a structured error, `ToolError`:

| Field | Content |
| --- | --- |
| `code` | `invalid_input`, `not_found`, `ambiguous`, or `execution_failed` |
| `message` | a human-readable explanation of the failure |
| `hint` | optional: a suggestion for how to retry successfully |
| `candidates` | for an ambiguous target: the matching items to choose between |

`ambiguous` carries `candidates` (full UUID, type, title). Because the error is part of the declared output schema, every failure is machine-parseable and self-correcting: the model sees candidates and a hint instead of an opaque error string. Protocol-level errors - MCP `isError` - are reserved for transport-level failures only (database I/O errors, a canceled request), which the model cannot act on.

The four codes are the whole vocabulary on both backends; the cloud backend adds cases, not codes. `execution_failed` also covers a failed sync and an unfinished first sync, the latter with a progress message (RFC 019 section 6, RFC 020 section 4), and a commit that conflicts a second time (RFC 021 section 1). `invalid_input` also covers a tag title that does not exist on the cloud backend (RFC 021 section 3) and, on either backend, a request for something the backend cannot do (RFC 022 section 6).

### Server command and configuration

- `things3 mcp` registers in the CLI's Actions group and serves the tools over stdio from the Node runtime; the process exits cleanly on stdin EOF or SIGINT/SIGTERM (RFC 022 section 5).
- Transports: stdio for `things3 mcp`, Streamable HTTP for the Cloudflare Worker. Serving HTTP from Node and authenticating the HTTP endpoint belong to the deployment RFC (RFC 018 section 1, RFC 022 section 5).
- Backend: `THINGS_BACKEND` or `--backend` selects `local` (the default) or `cloud`. The cloud backend reads `THINGS_EMAIL`, `THINGS_PASSWORD`, and `THINGS_TIMEZONE` from the runtime's configuration and secret store (RFC 018 implementation notes).
- The global `--db` flag selects the database on the local backend with the precedence of every other command (`--db`, then `THINGSDB`, then discovery; RFC 022 section 1); the other global list/format flags are accepted and ignored per the CLI's uniform-surface convention.
- `--read-only` (local backend): registers only the six read tools. The write tools and `open` are not registered at all (not merely rejected), so clients cannot even list them. Read-only is defined as "never executes the URL scheme", which is why `open` - harmless but scheme-executing, and acting on the user's screen - is excluded.
- `THINGS_WRITES` (cloud backend): writes are off by default, so a deployment is read-only until its owner turns them on. With the switch off, the six read tools and `open` are registered and the write tools are not; `open` stays because on the cloud backend it returns a link and changes nothing (RFC 021 section 5).
- `--max-limit N`: lowers the list page-size cap for the whole session (the default page size is clamped down with it); `0` uses the built-in maximum of 100 and a negative value is rejected outright, so a mistyped cap fails loudly instead of leaving the session uncapped. It can only tighten the cap, never raise it, so a model can never request a larger page than the operator allows.
- `--log-level debug|info|warn|error` (default `info`): structured logs to stderr. stdout belongs exclusively to the protocol.
- Server identity: name `things3`, version that of the release being run.

### Lifecycle and concurrency

On the local backend one database handle lives for the whole server session, opened read-only exactly as for every other command (RFC 022 section 1) and closed when the serve loop returns. This is safe: the handle never writes, each query is an independent read transaction under WAL, and the URL-scheme auth token is fetched once and cached. Reads run concurrently; only writes serialize (see above). If the database file is replaced while the server runs (app reinstall), reads fail visibly until restart - accepted for a local tool.

On Cloudflare one named Durable Object instance is the account. It owns the replica and the sync cursor and runs one event at a time, so a sync and a write can never interleave, two tool calls cannot race each other, and a read never observes a half-applied page; no write lock is needed (RFC 018 section 4, RFC 020 section 4, RFC 021 section 1). The Worker entry keeps no state between requests.

### Testability

The house rule extends verbatim: MCP write-tool tests never run `open` or `osascript`, and no test needs Things installed. Handlers reach the URL scheme only through the injected `run` dependency (RFC 018 section 4); production starts the process, tests inject a recorder that captures the URL, asserted with the same parsing style as the CLI's `--dry-run` tests. Verification is deterministic in tests via the injectable clock of `core/verify` (instant unverified path) and fixture timestamp bumps (confirmed path). Coverage runs at two levels: direct handler calls against the fixture database in `testdata/` for behavior, and protocol-level tests for protocol concerns - schema enforcement, structured content, and read-only tool listing.

The rewrite adds two requirements. Parity with the Go server is tested, not argued: golden outputs of the read tools and golden URLs of the write tools, generated by the Go implementation over the same fixture, must be reproduced (RFC 020 section 5, RFC 022 section 7). And tests of the cloud backend never touch the network: protocol tests replay recorded responses, and a tool test over the real Worker entry covers schema enforcement and structured content (RFC 018 and RFC 020 implementation notes).

## Implementation Notes

- SDK: the official MCP TypeScript SDK (`@modelcontextprotocol/server`) with a schema library for tool input; the Worker adds the Agents SDK for its MCP handler (RFC 018 implementation notes). A tool returns structured content that conforms to a declared output schema, and its input schema carries the enums. Structured content, failure-envelope schema conformance, and enum rejection are proven by protocol tests on the pinned SDK version before tool logic is built on them.
- Module plan: `core/tools` holds server construction and registration, the input schemas, the result shapes, conversion from the read model, pagination, typed wrappers over `core/resolve`, and one handler group per tool family (list, search, get, add, complete, schedule, move, edit, open), each with its tests, plus a protocol-level test suite. The server is built from its configuration (version, read-only, page-size cap, logger) and the dependencies it is handed (RFC 018 section 4), which is where tests substitute a recorder and a pinned clock. The attribute rules the write tools share live in `core/change` (RFC 017 section 3).
- `when` accepts `today`, `tomorrow`, `evening`, `anytime`, `someday`, or `YYYY-MM-DD`. The relative words are resolved against the `Clock` (RFC 020 section 3): the system time zone on the local backend, which is correct for a local stdio server, and the configured `THINGS_TIMEZONE` on the cloud backend.
- Implementation order: originally scaffolding and an SDK spike, read tools, write tools, `open` plus read-only registration, command wiring, then docs with Claude Code and Claude Desktop configuration snippets. The rewrite follows the phases of RFC 018 section 7: the six read tools and `open` on both backends, proven by golden files, then the six write tools, as URL-scheme calls locally and as commits behind the write switch in the cloud.
- The old `things3-mcp-server` repository is archived on GitHub once `things3 mcp` ships; nothing in this repo references it.
- Out of scope for v1, recorded for later: MCP resources/prompts, an `output_mode` token-thinning parameter, trashed-project access, and AppleScript-backed operations the URL scheme cannot express (delete/trash). HTTP transport was on this list and arrives with the rewrite as the Worker's Streamable HTTP endpoint. Trash and restore are operations the Things Cloud protocol allows; the cloud backend leaves them out of its first version, to follow the tool surface review (RFC 021 section 3).
