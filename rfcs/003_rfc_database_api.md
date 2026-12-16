# RFC 003: Database API

Status: Retired with the Go library (RFC 018) Author: @moond4rk Revised: 2026-12-16 (TypeScript rewrite, RFC 018)

## Summary

This RFC defined the read side of the Go library: read-only access to the Things database behind typed results, one method per sidebar list for the common reads, chainable query builders for everything else, and the URL-scheme token read from the same database so that updates need no configuration. What it specified was a public Go API, and the TypeScript rewrite has no library API in its first version (RFC 018 section 1).

## What Survives

- The app's database is opened read-only and never written to: RFC 022 section 1.
- An explicit database path takes precedence over discovery: RFC 022 section 1.
- The URL-scheme token is read from the database, never asked for: RFC 022 section 2.
- Reads named after the sidebar lists (Inbox, Today, Upcoming, Anytime, Someday, Logbook, Deadlines, Trash) are the eight views, with the membership and order RFC 016 later gave them: RFC 020 section 1.
- What the builders could filter (identity, relationship, existence, status, start bucket, date conditions, text search) is the field list of `TaskFilter`: RFC 009 section 5.
- Results are typed domain objects, and a caller never sees SQL: RFC 009 section 2.

## What Was Retired

- The query builders and their terminal methods. They were the Go library's public API and are not ported (RFC 018 sections 1 and 5, RFC 009 section 8).
- The union `Task` result and its type filter. RFC 009 had already replaced them with one type per concept.
- The convenience methods beyond the eight views (all todos, all projects, completed, canceled, created within, get, search, checklist items). Lookup and search are tools over the read model (RFC 014, RFC 020 section 4).
- The internal database handle and its functional options. The read model is handed a `SqlDatabase` and a `Clock` instead (RFC 018 section 4). The SQL logging option has no counterpart in RFC 018 to 022.
- The exported Go error values. Domain failures are reported through the tool error contract (RFC 014, RFC 020 section 4).
- The Go file layout and test examples.

The full original text is in the repository history before the TypeScript rewrite.
