# RFC 005: Unified Client API

Status: Retired with the Go library (RFC 018) Author: @moond4rk Revised: 2026-12-16 (TypeScript rewrite, RFC 018)

## Summary

This RFC put database reads and URL-scheme writes behind one client object, so that a caller opened one thing, never handled the authorization token, and found every operation under a name that states its intent: add, update, show, batch. It also fixed how the app is driven by default: a change runs in the background, and navigation brings the app forward.

## What Survives

- Reads and writes take different roads behind one surface. On the local backend reads query the app's database and writes go through the URL scheme (RFC 018 section 3, RFC 022). The one surface is now the tool set, identical on both backends (RFC 022 section 6).
- The token is read from the database automatically and never asked for: RFC 022 section 2.
- A write does not steal focus, and opening an item brings the app forward: RFC 022 sections 2 and 4.
- The URL-scheme operations the client wrapped (`add`, `add-project`, `update`, `update-project`, `json` for batch creation, `show`) are the local backend's write and navigation path: RFC 022 sections 2 and 4.
- Names state intent. The tools are verbs (`add_todo`, `add_project`, `complete`, `schedule`, `move`, `edit`, `open`): RFC 014, kept by RFC 020 section 4 and RFC 021 section 3.

## What Was Retired

- The `Client` type and its `NewClient()` constructor. The rewrite has no library API in its first version (RFC 018 section 1); a backend hands the core a `SqlDatabase`, a `Clock`, and a way to carry out a change (RFC 018 sections 3 and 4).
- Functional options (`WithDatabasePath`, `WithPrintSQL`, `WithForeground`, `WithBackground`, `WithPreloadToken`). Configuration is environment variables and command-line flags (RFC 018 Implementation Notes, RFC 022 sections 1 and 5).
- The builder type names and the renames this RFC recorded. URL building moves into `core/scheme` (RFC 018 section 5, RFC 022 section 2), where it has no public naming contract.
- Lazy token loading behind a mutex, a detail of the Go client.
- The convenience query methods and the query builders the client exposed (RFC 009 section 8).

The full original text is in the repository history before the TypeScript rewrite.
