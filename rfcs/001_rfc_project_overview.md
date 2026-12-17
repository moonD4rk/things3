# RFC 001: Project Overview

Status: Reference Author: @moond4rk Revised: 2026-12-17 (statuses of the rewrite, RFC 023 to 025)

## Summary

things3 gives people and AI assistants access to the Things 3 task manager: the app's sidebar views, lookup and search, and the verbs that change items. It began as a Go port of the Python things.py library, grew a command line and an MCP server, and shipped in that form through v0.6.0. RFC 018 rewrites it in TypeScript around two backends, so that the same tools work on a Mac next to the app and anywhere else through Things Cloud. This document is the map: what the project is, how the parts fit, and which RFC specifies what.

## Architecture

```
surfaces        MCP over stdio        MCP over HTTP        command line
                      |                     |                    |
core            tools -> resolve -> change -> read model (views, filters, SQL)
                      |
backends        local                                cloud
                the app's database, read-only        a replica folded from Things Cloud history
                writes through the URL scheme        writes as history commits
                      |                                    |
runtimes        Node on macOS                        Cloudflare Worker, or Node
```

The single most important architectural fact has not changed since the first version: **reads and writes take different roads**. A read is always a SQL query against a database in the Things schema. A write never touches that database directly; it goes through the URL scheme on the local backend and through a history commit on the cloud backend, and is then confirmed by reading.

### Design Principles

| Principle | Meaning |
| --- | --- |
| One read model | Both backends expose the Things schema, so one set of SQL serves both (RFC 019, 020). |
| Views mean what the app means | Each view has the membership and order of the app's own list (RFC 016). |
| Flat data model | No nested items. Upward relationships come inline from joins; downward relationships are separate queries (RFC 009). |
| Effective containers | An item reports where it lives, not what its row stores (RFC 015). |
| Scopes are opt-out | Queries return live items; trashed items and repeating templates are included only on request (RFC 015). |
| The clock is injected | "Today" comes from a clock handed to the read model, never from the database or a bare system call (RFC 020). |
| Hard limits stay hard | What a backend cannot do is stated and refused, never worked around (RFC 021, 022). |
| The core is platform-free | Storage, time, network, and process execution are handed in (RFC 018). |

## RFC Index

Status labels: **Draft** is a design not yet built. **In progress** is a design partly built; its Implementation Notes say which parts. **Implemented** is a design of the rewrite that is built. **Specification** is behavior implemented in Go through v0.6.0 that the rewrite must reproduce; its TypeScript port is tracked in RFC 018. **Reference** is descriptive material. **Superseded** and **Retired** are short historical records; their original text is in the repository history.

| RFC | Title | Status | What it covers |
| --- | --- | --- | --- |
| 001 | Project Overview | Reference | This document |
| 002 | Database Schema | Reference | The Things SQLite schema, date formats, SQL patterns |
| 003 | Database API | Retired | The Go database layer |
| 004 | URL Scheme | Specification | The `things:///` commands and how the local backend builds them |
| 005 | Unified Client API | Retired | The Go client entry point and naming conventions |
| 006 | Interface Abstraction | Retired | The Go public interfaces |
| 007 | Test Fixture Database | Reference | Inventory of the fixture database the tests run against |
| 008 | Domain Model Redesign | Superseded by 009 | The first split of the union task type |
| 009 | Domain Model and Read Queries | Specification | Domain types, relationships, and what can be filtered |
| 010 | CLI Design | Superseded by 011 | The first command line |
| 011 | CLI Redesign - Task-Oriented Command Surface | Superseded by 012 | The second command line |
| 012 | CLI Ground-Up Rebuild | Specification | Commands, flags, output formats, exit codes |
| 013 | CLI List Pagination and Container Context | Specification | Pagination and the list envelope |
| 014 | MCP Server as a CLI Subcommand | Specification | The thirteen tools, the error contract, token efficiency |
| 015 | Read Model and Target Resolution Corrections | Specification | Effective containers, scopes, target resolution |
| 016 | App-Faithful Views | Specification | Membership and order of the eight views |
| 017 | Repeating Rules and the Complete Edit Surface | Specification | Repeat rule decoding and everything an edit can change |
| 018 | TypeScript Rewrite with a Local and a Cloud Backend | In progress | The rewrite: backends, layers, phases, repository transition |
| 019 | Things Cloud Sync and the Replica | Implemented | The cloud protocol, folding history, the feasibility spike |
| 020 | The Read Model and Read Tools on the Replica | Implemented | Porting the read model, parity by golden files |
| 021 | Writes as Things Cloud Commits | Implemented | Cloud writes and the regime that guards them |
| 022 | The Local Backend | Implemented | The Mac database, the URL scheme, `open` on both backends |
| 023 | The CLI on Both Backends | Implemented | The commands of RFC 012 and 013 over the shared core, on either backend |
| 024 | Authentication and Deployment | In progress | The bearer token, OAuth for clients that need it, deploying the Worker, shipping the command line |
| 025 | Tool Surface Review | Draft | Tool annotations and titles, and the cloud-only operations that may become tools |

### Reading Order

```
001 Project Overview
 |
 +-- 018 the rewrite ............ start here for anything about the TypeScript project
 |    +-- 019 cloud sync and replica
 |    +-- 020 read model and read tools
 |    +-- 021 cloud writes
 |    +-- 022 local backend
 |    +-- 023 command line
 |    +-- 024 authentication and deployment
 |    +-- 025 tool surface review
 |
 +-- behavior both backends must reproduce
 |    +-- 009 domain model      015 corrections      016 views      017 repeat rules, edits
 |    +-- 014 MCP tools         012, 013 command line
 |
 +-- reference
      +-- 002 database schema   004 URL scheme       007 test fixture
```

## Goals

1. **The app's meaning, exactly.** A view, a count, or a search returns what the app would show.
2. **Usable from anywhere.** On a Mac without an account password, and off a Mac through Things Cloud.
3. **One surface for people and models.** The command line and the MCP tools share resolution, rules, and confirmation.
4. **Reads never risk data.** The app's database is opened read-only; the replica is derived and can be rebuilt.
5. **Writes are confirmed.** Every write reports whether it was verified, and how.
6. **Few dependencies.** Each one is named and justified in RFC 018.

## Non-Goals

1. Writing to the Things app's database.
2. Working around a backend's limits (RFC 021, 022).
3. Hosting several accounts in one deployment.
4. Handling x-callback-url responses.
5. A public library API in the first version of the rewrite (RFC 018).

Two former non-goals are now goals: running off macOS, and serving over HTTP. A third, change detection, remains out: Things Cloud is polled on demand, not watched (RFC 019).

## Database Compatibility

The local backend reads the Things 3 database at:

- Default: `~/Library/Group Containers/JLMPQHK86H.com.culturedcode.ThingsMac/Things Database.thingsdatabase/main.sqlite`
- Override: an explicit path, or the `THINGSDB` environment variable (RFC 022)

The cloud backend keeps a replica with the same table and column names (RFC 019).

## Type System

### Database Enums

Integers in the database, names everywhere else:

| Type      | Values                                      |
| --------- | ------------------------------------------- |
| Task type | 0 = to-do, 1 = project, 2 = heading         |
| Status    | 0 = incomplete, 2 = canceled, 3 = completed |
| Start     | 0 = Inbox, 1 = Anytime, 2 = Someday         |

### URL Scheme Enums

| Type | Values |
| --- | --- |
| When | today, tomorrow, evening, anytime, someday, or a date |
| List | inbox, today, anytime, upcoming, someday, logbook, and the others listed in RFC 004 |
| Command | add, add-project, update, update-project, show, search, version, json |

## Dependencies

| Dependency | Purpose |
| --- | --- |
| The MCP TypeScript SDK | Tool definitions and transports |
| The Cloudflare Agents SDK | The MCP handler in a Worker |
| A schema library | Tool input validation |
| A SQLite driver for Node | The local backend and the self-hosted cloud backend |

## Quality Requirements

- TypeScript in strict mode; every exported identifier is documented.
- Table-driven tests for query generation, URL building, and commit shapes.
- Tests run against the fixture database in `testdata/` with a pinned clock; no test depends on the system date.
- No test runs `open` or `osascript`, needs Things installed, or reaches Things Cloud.
- Parity with the Go implementation is proven by golden files, not argued (RFC 020, 022).
- English only, no emoji, no local machine paths, in every artifact.

## References

- Python origin: https://github.com/thingsapi/things.py
- Things URL scheme: https://culturedcode.com/things/support/articles/2803573/
- Things Cloud reference implementations: listed in RFC 018
