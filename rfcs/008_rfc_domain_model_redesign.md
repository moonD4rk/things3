# RFC 008: Domain Model Redesign

Status: Superseded by RFC 009 Author: @moond4rk Date: 2026-02-24 Revised: 2026-12-16 (TypeScript rewrite, RFC 018)

## Summary

This RFC proposed replacing the single union task type with one type per concept (todo, project, heading, area, tag, checklist item), separating the database layer from the public model, and moving every value conversion out of SQL into one conversion step. It also fixed the vocabulary: the word is "todo". RFC 009 superseded its type definitions and its query design; the motivation and the layering it started carried through.

## What Survives

- One type per concept and no union task type: RFC 009 sections 1 and 2.
- SQL selects stored values unchanged, and enumerations, packed days, and timestamps are decoded in one place: RFC 009 section 3, with the codecs in `core/replica` (RFC 018 section 5).
- "todo" is the canonical word, in type names, in serialized type values, and in prose: RFC 009 section 1.
- A parent is referenced inline by identifier and title, with no separate reference type: RFC 009 sections 1 and 4.
- Position columns order results and are not model properties, while `trashed` and `start` are: RFC 009 sections 2 and 5.
- No type property on areas, tags, or checklist items: RFC 009 Implementation Notes.
- The database layer is kept apart from what consumers see: now the module layout of RFC 018 section 4.

## What Was Retired

- Nested children (`Project.Items`, `Heading.Todos`, and the lists on `Area` and `Tag`). RFC 009 made the model flat.
- Its property names and shapes: one stop date, `Created`, `Modified`, `ReminderTime`, and an optional start bucket. RFC 009 split the stop date by status, renamed the rest, and made `start` always present.
- The decision against heading queries. RFC 009 added them, because a project's headings are read by query.
- The open question of what a mixed list returns. RFC 016 answered it with `Item`.
- The Go package split (`internal/database`, `internal/scheme`), the raw row types, the conversion functions, and the typed builder entry points, retired with the Go library (RFC 018 section 5).

The full original text is in the repository history before the TypeScript rewrite.
