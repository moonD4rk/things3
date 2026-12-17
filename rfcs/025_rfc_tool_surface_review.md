# RFC 025: Tool Surface Review

Status: Draft Author: @moonD4rk Date: 2026-12-17

## Summary

The rewrite kept the Go server's thirteen tools exactly (RFC 020), so that the golden files could prove it. With both backends working, this RFC reviews that surface, as RFC 014 and RFC 018 promised. It adds what MCP offers and the Go server never used, tool annotations and titles, and it decides which of the abilities the cloud has and the URL scheme lacks become tools: moving to the Inbox, checking off a checklist item, and moving to the Trash, each on the cloud only and each behind its own capture and soak. Everything else stays as it is, and the command line follows every change, since knowing the command line is knowing the tools (RFC 014).

## Design

### 1. Annotations and titles

Every tool declares MCP annotations, so that a client can allow reads without asking and ask before a write, and a human-readable title:

| Tool | Title | readOnly | destructive | idempotent |
| --- | --- | --- | --- | --- |
| `list_todos`, `list_projects`, `list_areas`, `list_tags`, `search`, `get` | List To-Dos, ..., Get Item | yes | no | yes |
| `add_todo`, `add_project` | Add To-Do, Add Project | no | no | no |
| `complete`, `schedule`, `move` | Complete, Schedule, Move | no | no | yes |
| `edit` | Edit | no | yes | yes |
| `open` | Open in Things | no on the local backend, yes on the cloud | no | yes |

`edit` is the one destructive tool: it replaces a title, a note, or a set of tags, and the old value is gone. `complete`, `schedule`, and `move` change state the app can change back. Every write is idempotent but the two adds, because a repeated write that would change nothing is not sent (RFC 022 section 3). `openWorldHint` is false everywhere: the tools reach one account, never arbitrary sites. The golden files are unaffected, since they compare answers, not the tool list.

### 2. What the cloud can do and the URL scheme cannot

RFC 014 deferred three abilities to this review. The rule of RFC 022 section 6 decides how they appear: a parameter that one backend cannot honor is still in the schema, the instructions of that backend say it is unavailable, and a call that uses it answers `invalid_input` before anything is sent. A separate tool for one backend is avoided where a parameter will do, so the surface stays one surface.

- **Move to the Inbox.** `move` accepts `to: "Inbox"` on the cloud: the to-do's project, area, and heading are cleared and its start becomes the Inbox. A project cannot move to the Inbox, on any backend. Locally the URL scheme still cannot, and says so.
- **One checklist item at a time.** `complete` accepts a checklist item as its target on the cloud, by the item's UUID (which `get` returns) or by its title within a to-do named in a new `parent` parameter. Locally the checklist can still only be replaced or extended (RFC 017).
- **The Trash.** A new `trash` tool moves a to-do or project to the Trash, and with `restore: true` takes it out again, on the cloud only; locally the URL scheme has no delete. It is destructive in its annotations, so a client asks before running it. Emptying the Trash is never offered: it is the one change the app cannot undo.

Each is a new commit shape, so each needs what RFC 021 requires of every shape: a capture of the app doing the same thing, a builder tested against it, and a step in the soak, before it is offered.

Abilities the cloud has that stay out:

- Changing repeating series: the app generates occurrences itself, and a wrong rule corrupts every future one. Recurrence stays read-only.
- Creating areas, tags, and headings: rare in an agent's work, done in seconds in the app, and an unknown tag stays an error on the cloud rather than a silent creation. Revisited if use shows a need.
- Ordering (`ix`, `ti`): placement follows the app's rules for new and moved items; reordering by hand belongs to the app.

### 3. What stays

- The thirteen tools, their names, and their verb-shaped schemas (RFC 014). Merging `schedule` into `edit` or splitting `list_todos` by view were considered and rejected: each would grow one schema to save one tool, and models choose well among small single-purpose tools.
- Pagination, the `days` windows, and notes truncation (RFC 014, token efficiency).
- Single-item adds. A batch `add_todos` would save round trips when an agent adds many to-dos at once, and both backends could do it in one step (the URL scheme's `json` command, one commit). It waits for evidence that the round trips matter: `add_project` with `todos` already covers the common case of planning a project.
- Resources and prompts. Clients surface MCP resources inconsistently, and the tools already reach every list; no resource or prompt is added.

## Implementation Notes

- Order: annotations and titles first, on both backends, with the command line unchanged; then the Inbox move, the checklist item, and the Trash, each as its own capture, builder, shape test, soak step, and tool change, in that order of value.
- The instructions generator states each backend's abilities, as it does today, so a model on the local backend is told that the Inbox, single checklist items, and the Trash are out of reach before it tries.
- The command line gains the same abilities: `move --to inbox` and `trash` (with `--restore`) on the cloud, and `done` on a checklist item by UUID.
