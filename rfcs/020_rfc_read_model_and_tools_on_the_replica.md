# RFC 020: The Read Model and Read Tools on the Replica

Status: Implemented Author: @moonD4rk Date: 2026-12-16

## Summary

The read model that RFC 009, 015, 016, and 017 specify is ported to TypeScript with its behavior unchanged, and runs the same SQL against either backend's database: the Things app's own on a Mac (RFC 022) or the replica of RFC 019. The six read tools keep the names, parameters, envelope, and error contract of RFC 014. Parity is not argued, it is tested: the Go implementation generates golden outputs over the shared fixture database, and the TypeScript implementation must reproduce them exactly.

## Design

### 1. Same SQL, different executor

The replica keeps the Things schema, so the app's database, the fixture in `testdata/` (a real Things database), and the replica are the same shape. The read model receives a `SqlDatabase` (RFC 018) and does not know which one it is talking to: a Node SQLite driver over the app's database or the fixture file, or the Durable Object's storage.

What is ported is the layer beneath the Go query builders: `TaskFilter`, the SQL generator, the effective-container expressions, the scan and conversion code, and the views. The builders themselves were the Go library's public API and are not ported; a view is still a filter plus an order (RFC 016), expressed as a plain function.

Everything the earlier RFCs fixed stays fixed:

- Flat model: `Todo`, `Project`, `Heading`, `Area`, `Tag`, `ChecklistItem`, and `Item` for lists that mix todos and projects.
- Effective containers: a todo reports the project and area it lives in, not what its row stores.
- Scopes are opt-out: trashed items and repeating templates are excluded unless asked for.
- The eight views (`inbox`, `today`, `upcoming`, `anytime`, `someday`, `logbook`, `deadlines`, `trash`) keep the membership and order derived against the app.
- Target resolution keeps its tiers: full identifier, prefix of four or more characters, exact title, title substring, then narrowing to the single open (or single closed) match.

### 2. Durable Object SQL limits

Three documented limits of Durable Object SQLite change how the SQL is written, without changing what it means:

| Limit | Effect on the port |
| --- | --- |
| A `LIKE` or `GLOB` pattern is at most 50 bytes | The Go code builds `LIKE` patterns for search, identifier prefixes, and title substrings. The port uses `instr()` and `substr()` comparisons with bound parameters instead. `LIKE` folds case for ASCII only; the replacement applies `lower()` to both sides to keep exactly that behavior. |
| At most 100 bound parameters per query | Batched lookups (tags or checklist items for a page of todos) are chunked. |
| A statement is at most 100 KB | No statement inlines user data; values are always bound. |

The replacements also run against the fixture in tests, so the limits cannot be met for the first time in production.

### 3. The clock

"Today" comes from the clock handed to the read model, which yields the current calendar day in the account's time zone. The local backend takes the zone from the system, as the Go version does. A Worker has no local time, so for the cloud backend the IANA time zone is configuration (`THINGS_TIMEZONE`). Every relative filter and view takes the clock, as in the Go implementation, and tests pin it to the same instant the Go tests use.

Calendar days in the replica are zone-free packed integers (RFC 019), so for them the zone affects only which day counts as today. Timestamps are different: a filter that asks on which day something happened, such as the Logbook's window over the completion time, must turn the instant into a day in the account's zone. The Go SQL does this with SQLite's `localtime` modifier, which is the machine's zone on a Mac and UTC in a Worker. This is the one place where the SQL is not carried over unchanged: the port computes the day boundaries from the clock and compares instants, on both backends. On the cloud backend a missing or invalid time zone is a startup error, not a silent fall back to UTC: a wrong zone misfiles items in Today and Upcoming for several hours a day.

### 4. Tools

The six read tools are registered unchanged: `list_todos`, `list_projects`, `list_areas`, `list_tags`, `search`, `get`.

- Input schemas are the same, with the same enums for views, statuses, and sort keys.
- Lists return `{ items, total, page, pages }`, `items` never null, default page size 20, maximum 100.
- Domain failures ride the envelope as `ToolError` with `invalid_input`, `not_found`, or `ambiguous`; `execution_failed` now also covers a failed sync and an unfinished first sync.
- The repeat rule is reported as the same summary string.
- The server instructions text is carried over and corrected where it describes the Mac (it no longer "queries the local database").

Each call asks the backend to become current, then queries, then converts. For the local backend the first step does nothing. For the cloud backend it is an incremental sync inside the Durable Object, and because the object handles one event at a time, a read never observes a half-applied page.

`open` is registered on both backends with a different effect on each: it opens the app locally and returns a link in the cloud (RFC 022).

Shortcomings of the current tool surface are recorded as they are found during the port and left alone. Changing the surface and proving parity at the same time would make a failed comparison ambiguous. The surface is reviewed in its own RFC before the write tools are built.

### 5. Parity

**Golden files.** A generator in the Go test suite, run on `main`, calls each read tool through the existing in-memory MCP transport with the pinned clock, over a fixed matrix of arguments: every view, every list with each filter and sort, pagination boundaries, search hits and misses, `get` by each resolution tier, ambiguous and not-found targets. It writes one JSON file per call into `testdata/golden/`. The TypeScript tests replay the matrix against the same fixture and compare structured results exactly.

The fixture stores repeat rules as property lists while the replica stores JSON (RFC 019). The rule decoder takes a parsed object, with two small front ends: JSON for the replica and an XML property-list reader, which is also what the local backend uses in production.

**Live comparison.** For an account that also has a Mac, the same matrix can be run by the Go server against the Mac database and by this service against the replica, and the outputs diffed. This extends the spike's row-level comparison (RFC 019) to the level users see. It is manual and never part of CI, because it reads private data.

## Implementation Notes

- Order: `SqlDatabase` over the fixture, model types and conversion, filters and SQL generation, views, resolution, tool definitions, then the Durable Object wiring.
- The golden generator is merged to `main` as an ordinary Go change, because it must run where the Go code still exists. Its output is committed to `ts`. As built, it was not merged there: it is the one commit the `go` branch holds after `v0.6.0`.
- Each view gets a test that names the RFC 016 rule it protects, so a failing golden comparison points at a rule and not only at a diff.
- As built: the tools register Go's JSON Schemas unchanged through the SDK's `fromJsonSchema`, and return the result as structured content and as JSON text. The golden replay covers every case over the in-memory transport; `rejected_` cases compare only that the call failed, because the TypeScript SDK words schema errors differently from the Go one. `open` adds `url` and `opened` to the Go result (RFC 022).
- As built: the Worker forwards `/mcp` to the account's Durable Object, which serves the server through the SDK's `createMcpHandler`; 2025-era clients are served statelessly. Until the deployment RFC settles how users sign in, a shared bearer token (`THINGS_MCP_TOKEN`) guards the endpoint, and without it the endpoint is off.
- As built: an object handles one event at a time only between awaits; a sync awaits Things Cloud, so two calls could otherwise run two syncs and fold a page twice. Every caller, the alarm included, shares the sync that is running.
- As built: until the first sync reaches the head, or while a refold after a replica format change is unfinished, every tool answers `execution_failed` with the progress in its message.
- Live comparison, 2026-12-17, on the test account: 125 calls (every view, every project status, four searches, and `get` and `open` for each of the 53 items) gave equal results on the replica and on a copy of the app's database.
- A tool test over the real Worker entry (through the Cloudflare Vitest integration) covers schema enforcement and structured content, as `protocol_test.go` does for the Go server.
