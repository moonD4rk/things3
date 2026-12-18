# RFC 015: Read Model and Target Resolution Corrections

Status: Specification (implemented in Go through v0.6.0; TypeScript port tracked in RFC 018) Author: @moonD4rk Date: 2026-11-12 Revised: 2026-12-16 (TypeScript rewrite, RFC 018)

## Summary

An audit against a live Things 3.24 database (schema version 29) and against the app itself, read through AppleScript, found that the storage layer the project reads has not drifted, but that several things the read model and the CLI reported were wrong. This RFC records the corrections that do not change the shape of the sidebar views (those follow in RFC 016): what a todo says about its project and area, how packed dates decode, what "today" means, how a query picks one item out of several, and what happens when the item it picks cannot be modified. It amends the read model of RFC 009, the resolver contract of RFC 012, and the tool contracts of RFC 014. Two principles drive every change below: a row reports where the item lives in the app rather than what its columns happen to store, and every UUID the tool prints must be a UUID the tool accepts.

The corrections hold on both backends of RFC 018, because both expose the Things schema: the local backend reads the app's own database, and the cloud backend reads a replica that keeps the app's table and column names (RFC 019). One read model in `core/readmodel` and one resolver in `core/resolve` run the same SQL against either (RFC 020), so a rule below is stated once and names a backend only where the two supply an input differently.

## Design

### 1. A todo reports its effective containers

Things stores a container reference only on the item directly inside it. A todo under a heading has a `heading` and nothing else; a todo in a project has a `project` and no `area`. The old read model copied those columns, so a todo under a heading had no project (it rendered without its `@Project`, and `anytime` filed it under "No Project") and an area filter matched only the loose todos of an area, which for anyone who keeps their work in projects is nothing at all.

The read model now resolves both. A todo's project is its own or its heading's; its area is its own, its project's, or its heading's project's. The container filters of `TaskFilter` (in a given project, has any project, in a given area, has any area) test those same expressions, so a filter always tests the value a row reports. A project's own area is unchanged, since a project carries its area itself. The expressions are part of the read model's SQL, so they resolve a replica row exactly as they resolve a row of the app's database.

Text search no longer matches the area title. It was inherited from things.py, and with inherited areas it would return every todo of an area whose name merely contains the query. A search matches an item's own title and notes.

### 2. Packed dates

A Things date is `year<<16 | month<<12 | day<<7`. The decoder masked the year to 11 bits, on the assumption that the format was 27 bits wide. It is not: Things writes the year 4001 into the deadline of every repeating template that has one, meaning "each occurrence gets its own deadline", and 4001 masked to 11 bits is 1953. Every such template appeared in `upcoming` with `due:1953-01-01`. Older databases also store 0001-01-01, rather than NULL, for "no next occurrence".

The year is now read from every bit above the month field, and a date outside `[0002-01-01, 4001-01-01)` is a sentinel, decoded as no date. Decoding moved out of SQL: the query selects the raw integers and the date codec of `core/replica` is the single place that interprets them.

Timestamps are fractional Unix seconds. They were truncated to whole seconds, which made write verification (which waits for the modification date to advance past a baseline) report a second write within the same second as unconfirmed. They now decode at microsecond precision. An item whose modification date is NULL reports its creation date instead of an empty one.

The replica stores a day in the same packed form with both sentinels preserved, and a timestamp as received with its sub-second precision (RFC 019 section 4), so the one decoder serves both backends.

### 3. One clock

Relative date filters (past, future) and the composed views asked SQLite for `now`, while the CLI and MCP server computed their `--days` windows from the system clock on their own. Nothing could pin "today", so the fixture's absolute dates turned the test suite into a time bomb: it began failing the day a fixture todo scheduled for 2026-09-17 stopped being in the future.

There is now one clock, and the read model is handed it. It is the `Clock` contract of RFC 018 section 4: the current instant and the account's time zone, which together give the current calendar day. Every relative filter and view is rendered from it in the read model rather than delegated to SQLite, and the CLI and the MCP tools compute their `days` windows from the same clock.

Where the clock comes from depends on the backend (RFC 020 section 3). The local backend uses the system clock and the system time zone, which `THINGS_TIMEZONE` may override (RFC 022 section 1). A Worker has no local time, so the cloud backend takes the IANA zone from `THINGS_TIMEZONE`, and a missing or invalid zone is a startup error there, not a silent fall back to UTC, because a wrong zone misfiles items in Today and Upcoming for several hours a day. Calendar days are zone-free packed integers on both backends, so the zone decides only which day counts as today.

The fixture has one reference instant, and every test pins the clock to it.

### 4. Scopes: Trash and repeating templates

Queries return live items by default: not trashed, not inside a trashed project, and not a repeating template. That default is right for lists and wrong for identity. `TaskFilter` therefore carries the two exclusions as scopes a query opts out of: the include-trashed scope lifts the first, the include-templates scope lifts the second, and the trash-only scope keeps its meaning of "only the Trash". A `template` flag on a todo and on a project marks a repeating template; its start date is always its next occurrence, whichever query returned it.

### 5. Picking one item

The resolver's tiers are unchanged: exact UUID, UUID prefix of four or more characters, exact title, title substring; the first tier with a hit wins. What changed is what happens to the hits.

- **The UUID tiers reach everything that exists.** `trash` prints the UUIDs of trashed items and `upcoming` prints the UUIDs of repeating templates. Both used to answer "no item matches" when pasted back into `show`, which broke the round-trip guarantee RFC 012 is built on. The title tiers still match live items only.
- **Several hits narrow before they are called ambiguous**: first to the live ones, then to the single item with the preferred status. A repeating task leaves one open todo and a trail of completed copies, all with the same title; `done "Water plants"` used to stop with exit 2 and over a hundred candidates. The preferred status is open for every lookup and write except reopening, which prefers closed. A narrowing that would leave nothing is skipped, so a lone completed match is still returned. When the narrowing leaves several, only those are reported as candidates.
- **A write needs an item Things lets it change.** The URL scheme cannot modify a trashed item or a repeating template. A write that resolves to one stops with an explanation (exit 1 in the CLI, `invalid_input` in the MCP server) instead of sending a URL that Things would ignore: resolving a write target in `core/resolve` answers `ReadOnlyError` for the two. Reads and `open` are unaffected. The cloud backend refuses the same two targets with the same error (RFC 021 section 3).

### 6. Opening the app's search

The MCP `open` tool documented its `query` parameter as full-text search but sent `show?query=`, which is Quick Find: it jumps to the area, project, or tag with that name and cannot find a todo at all. It now sends `search?query=`. `core/scheme` builds that URL beside the `show` URL, and the CLI gains `open --search <text>` so the two surfaces stay aligned. Which URL `open` builds does not depend on the backend; the local backend runs it and the cloud backend returns it as a link (RFC 022 section 4).

## Implementation Notes

- **Tags and checklists are EXISTS predicates.** The task query used to LEFT JOIN the tag and checklist tables and collapse the product with `SELECT DISTINCT`. A dangling tag reference next to a real tag produced two distinct rows for one task. The joins are gone: `has_tags`, `has_checklist`, and the tag filters are correlated `EXISTS` subqueries, each row is produced once, and a reference to a deleted tag is not a tag.
- **The row model carries raw values.** A task row holds the integer type, status, and start bucket as the database stores them, and they are converted to the model's enums once, in `core/readmodel`, rather than SQL producing strings that are parsed back.
- **Matching without `LIKE` patterns.** The UUID-prefix and title-substring tiers and text search were written as `LIKE` patterns. Durable Object SQLite limits a pattern to 50 bytes, so the port expresses them as `instr()` and `substr()` comparisons on bound parameters, applying `lower()` to both sides to keep the ASCII-only case folding `LIKE` has. What matches is unchanged, and the replacements run against the fixture as well (RFC 020 section 2).
- **Verification.** Each correction was checked read-only against a live database, comparing the CLI's output with the lists the app itself reports through AppleScript: heading children regained their project, an area filter reached the todos inside the area's projects, repeating templates lost their 1953 deadline, and titles that were ambiguous only because of completed namesakes resolved to the open item. In the port the corrections are held by the golden outputs the Go implementation generates over the shared fixture (RFC 020 section 5).
