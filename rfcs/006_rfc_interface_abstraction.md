# RFC 006: Interface Abstraction

Status: Retired with the Go library (RFC 018) Author: @moond4rk Revised: 2026-12-16 (TypeScript rewrite, RFC 018)

## Summary

This RFC narrowed the Go library's public surface to one entry point and a set of small interfaces. Every query builder and URL builder was returned as an interface, the concrete types behind them were hidden, and the separate constructors for the database and the URL scheme were removed. Breaking existing callers was accepted to get there.

## What Survives

- Internals are not a public surface. The first version of the rewrite publishes no library API at all: what users reach is the tool set, and after it the CLI (RFC 018 sections 1 and 7).
- Code depends on small contracts, not on concrete platform types. The core is handed `SqlDatabase`, `Clock`, `fetch`, and `run` (RFC 018 section 4). It is the same principle, moved from the library boundary to the platform boundary.

## What Was Retired

- The six-layer interface hierarchy: executors, filter sub-builders, filter groups, query builders, URL builders, batch builders. It described a Go public API that has no counterpart in the first version (RFC 018 section 1).
- `NewClient()` as the only exported constructor, and the unexported concrete types behind the interfaces.
- The query-builder interfaces in particular. What they could filter is now the field list of `TaskFilter` (RFC 009 sections 5 and 8).
- The motivation from editor autocompletion, which concerned consumers of a Go package.

The full original text is in the repository history before the TypeScript rewrite.
