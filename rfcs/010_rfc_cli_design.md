# RFC 010: CLI Design

Status: Superseded by RFC 011 Author: @moond4rk Date: 2026-03-09 Revised: 2026-12-16 (TypeScript rewrite, RFC 018)

## Summary

RFC 010 proposed the first `things3` command-line tool: a read-only CLI over the typed query builders of RFC 009. It put the views and collections under one `list` command (`list inbox`, `list today`, `list projects`, and so on), gave `todo` and `project` detail commands whose flags chose a matching mode (UUID prefix, `--title`, `--search`), added a `search` command, and offered text, JSON, and YAML output.

## What Survives

- The view names `inbox`, `today`, `upcoming`, `anytime`, `someday`, `logbook`, and `deadlines`, the collections `projects`, `areas`, and `tags`, and `logbook --days` with its default of 30.
- Three output formats with text as the default, `-j, --json`, `-y, --yaml`, and `-n, --limit` where 0 means unlimited.
- The compact text row (status checkbox, short UUID, title, then `| date` and `| #tags`) and the vertical detail view; one match renders the detail view, several render a list.
- Lists show live items only: trashed items and the items of a trashed project are excluded by default.

## What Was Replaced

- The `list <view>` indirection: RFC 011 made the views and collections top-level commands.
- The `todo` and `project` commands and their matching-mode flags (`--title`, `--search`, `--uuid`): RFC 011 replaced them with one resolver behind `show`.
- The read-only scope: RFC 011 added the write commands, the `trash` view, and `open`, all of which this RFC listed as future work.
- The Today view spelled out in the CLI as three concatenated queries: RFC 011 moved it behind a single Today view.
- A lookup with no match printing nothing: RFC 011 made it an error with exit code 1.

The full original text is in the repository history before the TypeScript rewrite.
