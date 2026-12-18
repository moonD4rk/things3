# RFC 022: The Local Backend

Status: Implemented Author: @moonD4rk Date: 2026-12-16

## Summary

The rewrite of RFC 018 keeps the mode the Go version has: on a Mac with Things installed, read the app's database and write through the URL scheme, with no account password and no network. This RFC specifies that local backend in TypeScript. Its read side is small, because the read model of RFC 020 already speaks the Things schema and only needs the file opened. Its write side is a port of `internal/scheme` and `internal/verify`, with the URLs it produces held equal to the Go implementation's by golden files. The RFC also defines `open` for both backends, since its meaning differs between them.

## Design

### 1. Reads

- **Finding the database.** The precedence is unchanged: an explicit path, then the `THINGSDB` environment variable, then discovery in the app's group container.
- **Opening it.** Read-only, always. The local backend never writes to the app's database; that boundary is as hard as it is in the Go version.
- **Version check.** The database records its schema version in its `Meta` table as `databaseVersion`. A version of 21 or lower is refused with an error that says the database is too old, as in the Go version.
- **Freshness.** The app keeps its own database current, so the step that prepares a read (RFC 018) does nothing here.
- **Repeat rules.** The app stores a rule as an XML property list. The rule decoder takes a parsed object (RFC 020); the local backend feeds it through a property-list reader, the cloud backend through JSON.
- **Clock.** The system clock and the system time zone, as in the Go version. `THINGS_TIMEZONE` overrides the zone and is otherwise not required here.

The read model, the views, and target resolution are those of RFC 020 without change. That the local database needs no code of its own beyond these points is the payoff of the replica keeping the Things schema (RFC 019).

### 2. Writes

Writes go through the `things:///` URL scheme, as today.

- **Commands.** `add`, `add-project`, `update`, `update-project`, and `json` for batch creation (RFC 017), built by typed builders that encode parameters the way the Go builders do.
- **Authorization.** The token is read from the database's settings table, never asked for.
- **Execution.** A change is sent in the background by asking the app, through `osascript`, to open the URL, so a write does not steal focus. Navigation (`show`, `search`) is sent with `open`, which brings the app forward. Each has an opt-in for the other mode, as in the Go version. Execution goes through the injected `run` dependency (RFC 018).
- **Limits.** Those of the URL scheme, unchanged and never worked around: no delete or trash, no move to Inbox, checklist items replaced or added but not edited one by one, repeating series read-only, tags never created.

`core/change` describes a change in terms neither backend owns: the fields to set, add to, or clear. Each backend renders it. The local renderer produces URL parameters; the cloud renderer produces a property patch (RFC 021). Rules that exist only because of the URL scheme live in the local renderer, not in `change`. The one such rule today is that setting a reminder re-sends the day the item already has.

### 3. Confirming a write

The URL scheme is fire and forget, so confirmation is a port of `internal/verify`: poll the database for up to two seconds, with an injectable clock. A schedule, move, or edit is confirmed by an advanced modification date or a changed checklist; `complete` is confirmed by the status itself.

One improvement comes from the cloud design and applies here too. Before sending, the change is compared with the item's current row; if nothing would change, nothing is sent and the result says so (RFC 021). This removes the case where the Go version could not tell a dropped write from one that changed nothing.

### 4. `open` on both backends

`open` takes exactly one of an item, a built-in list, or a search query. It builds a `things:///show` URL for an item or a list, or a `things:///search` URL for a query, and returns it in the result.

| Backend | Behavior | Result |
| --- | --- | --- |
| Local | Runs the URL, so the app comes forward showing the item | `{ url, opened: true }` |
| Cloud | Does not run anything | `{ url, opened: false }` |

On the cloud backend the link is the useful part. The URL scheme exists on iPhone and iPad as well as on the Mac, so a client on any of the user's devices can follow the link into the app. The tool description says which of the two a caller will get.

### 5. Runtime

The local backend runs on Node on macOS.

- `things3 mcp` serves the MCP tools over stdio, as the Go binary does, with `--read-only`, `--max-limit` (a cap on the list page size for the session), and `--log-level`. Standard output is the protocol; logs go to standard error. End of input and termination signals exit cleanly.
- The backend is chosen by `THINGS_BACKEND` or `--backend`, and defaults to `local`. The same entry with `cloud` runs the cloud backend on Node with the replica in a SQLite file, which is the self-hosted form of the service; serving it over HTTP belongs to the deployment RFC.
- `--read-only` registers only the read tools. Write tools and `open` are not registered, as in the Go version, because the local `open` acts on the user's screen.

### 6. One surface, two sets of abilities

The tools are identical on both backends. What a backend cannot do is stated, not hidden:

- The server instructions are generated from the backend's list of abilities, so a model is told the limits that actually apply.
- A call that asks for something the backend cannot do answers `invalid_input` with the reason, before anything is sent.

In the first version the abilities are nearly the same, because RFC 021 limits cloud writes to the six existing tools. They diverge when the cloud backend gains what the URL scheme cannot do, and this mechanism is what keeps that from becoming two tool sets.

### 7. Tests

The rules of the Go test suite hold:

- No test runs `open` or `osascript`, and no test needs Things installed. The `run` dependency is replaced by a recorder.
- **URL golden files.** A generator in the Go test suite, run on `main`, records the URL each write tool produces over a fixed matrix of arguments, using the existing recorder. The TypeScript builders must produce the same URLs, compared after parsing so that parameter order does not matter.
- The Go builders resolve `today` and `tomorrow` from the system clock, not the pinned one. The golden matrix therefore uses explicit dates wherever a day reaches the URL, so a golden file never records the day the generator ran.
- Read tools are covered by the golden files of RFC 020, which already run against the fixture database through a Node SQLite driver: that is the local backend's read path.
- Confirmation is tested as the Go version tests it, by changing fixture timestamps under a pinned clock.
- End-to-end checks against a live Things app stay manual.

## Implementation Notes

- Order: database discovery and the read-only open, the property-list reader, the stdio server with the read tools and `open` (phase 2 of RFC 018); then the URL builders, execution, confirmation, and the write tools (phase 3).
- The SQLite driver is Node's built-in module if it is stable in the pinned Node version, otherwise a maintained driver. Either way the choice is confined to `runtime/node`.
- The CLI is not designed here. It is phase 4 of RFC 018: a thin layer over the same core, with RFC 012 and 013 as its specification, working on either backend. Every command the Go CLI has is kept.
- How the Node build is distributed (a package registry, Homebrew) is settled with the CLI port.
- As built: the database is found as in the Go version (`--db`, then `THINGSDB`, then the app's `ThingsData-*` folder, then the folder of Things 3.15 and earlier), opened read-only, and refused at a `databaseVersion` of 21 or less. Today comes from `THINGS_TIMEZONE`, else the system's zone; an empty or unknown `TZ` reads as UTC, as in Go.
- As built: `open` runs `open <url>` and is refused off macOS. With `--backend cloud`, the replica is a file only its owner can read, `THINGS_TIMEZONE` falls back to the system's zone, and the credentials come from `THINGS_EMAIL` and `THINGS_PASSWORD`.
- As built: the writes replay the Go server's 88 golden write calls, URL for URL. A change is rendered after every lookup of the call, so a lookup failure is reported before a value the scheme cannot carry, as in Go. Writes are sent with `osascript` one at a time, each confirmed before the next, so two creates of one title cannot confirm each other.
- As built: a write is not sent when the item provably is as asked already: the same status, the same schedule (never for a past day, which the app may move to today), the same container, or an edit whose every part matches. The result is `verified: true` with the item and a message saying nothing was sent. Anything uncertain, such as unknown tags or a replaced checklist, is sent.
