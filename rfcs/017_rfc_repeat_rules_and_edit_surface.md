# RFC 017: Repeating Rules and the Complete Edit Surface

Status: Specification (implemented in Go through v0.6.0; TypeScript port tracked in RFC 018) Author: @moonD4rk Date: 2026-11-12 Revised: 2026-12-16 (TypeScript rewrite, RFC 018)

## Summary

Two statements in the project's own documentation turned out to be wrong, and each hid a missing capability. "The recurrence rule is persisted as an opaque binary blob" (RFC 013): it is an XML property list, and reading it tells a user how a task repeats and why a series produces no occurrences. "Checklists are replace-only" (RFC 012, RFC 014): the URL scheme can also prepend and append checklist items, and neither the CLI nor the MCP server could touch a checklist at all after creation. This RFC decodes the rule and closes the gap between what the URL scheme can change and what the tools let a caller change. It also puts the rules of an edit in one place, because the CLI and the MCP server had each grown their own copy and the copies had drifted.

All of it holds on both backends of RFC 018. The rule is a property list in the app's database and JSON with the same keys in the cloud replica, and one decoder reads either. The edit surface is the same on both; the local backend carries a change out as URL-scheme parameters and the cloud backend as a property patch in a Things Cloud commit.

## Design

### 1. Repeating rules

A repeating rule lives in `TMTask.rt1_recurrenceRule`. In the app's database it is an XML property list; in the cloud replica the same column holds JSON with the same keys, which is the one column whose content differs between the two (RFC 019 section 4). One decoder takes a parsed object and is indifferent to the encoding: the local backend feeds it through a property-list reader, the cloud backend through JSON (RFC 020 section 5, RFC 022 section 1). The keys are two letters:

| Key | Meaning |
| --- | --- |
| `fu` | Unit: 16 daily, 256 weekly, 8 monthly, 4 yearly |
| `fa` | Interval: every `fa` units |
| `tp` | 0 follows a fixed schedule, 1 counts from the day the previous occurrence was completed |
| `of` | Offsets within the period: `dy` day of month (zero-based, -1 for the last), `mo` month (zero-based), `wd` weekday (0 is Sunday), `wdo` weekday ordinal ("the 2nd Friday", -1 for the last) |
| `ed` | End date as Unix seconds; 4001-01-01 means the series never ends |

The read model decodes it into `Repeat` on `Todo` and `Project`: the unit, the interval, whether it counts from completion, the end date, and a summary in words ("every 2 weeks on Mon, Fri", "every month on the last day", "every 3 days after completion"). A generated instance reports the rule of the series it came from, so a todo in Today can say how it repeats. A rule that cannot be decoded leaves the item flagged as repeating with no `Repeat`, rather than failing the query.

Two states explain a series with no next occurrence, which Upcoming lists last (RFC 016): paused, read from `rt1_instanceCreationPaused`, and ended, a series that is not paused yet has no next occurrence because it passed its end date or used up its count. The CLI marks such rows `repeats (paused)` or `repeats (ended)`, detail views print the rule, and MCP items carry it as a `repeat` string, the same summary string on both backends (RFC 020 section 4).

Expanding a rule into future dates remains out of scope. The database stores the next occurrence, and that is what the views use. RFC 019 section 3 records the one case that may force a narrow exception: if Things Cloud does not carry the next occurrence, the replica must compute it from the rule and the two reference dates.

### 2. What can be edited

The URL scheme's `update` command accepts more than the tools exposed. The surface is now complete, and identical in the CLI and the MCP server:

| Attribute | Set | Add | Clear |
| --- | --- | --- | --- |
| Title | `--title` / `title` |  |  |
| Notes | `--notes` / `notes` | `--prepend-notes`, `--append-notes` / `prepend_notes`, `append_notes` | `--clear-notes` / `clear_notes` |
| Deadline | `--deadline` / `deadline` |  | `--clear-deadline` / `clear_deadline` |
| Reminder | `--reminder` / `reminder` |  |  |
| Tags | `--tags` / `tags` | `--add-tags` / `add_tags` | `--clear-tags` / `clear_tags` |
| Checklist (todos) | `--checklist` / `checklist` | `--prepend-checklist`, `--append-checklist` / `prepend_checklist`, `append_checklist` | `--clear-checklist` / `clear_checklist` |

A field and its clear counterpart are mutually exclusive. The real limit, stated wherever the old "replace-only" wording stood, is that existing checklist items cannot be checked off or changed one by one.

This is the surface on both backends; what differs is how a change is carried out. The local backend renders it as parameters of the URL scheme's `update` and `update-project` commands (RFC 022 section 2). The cloud backend renders it as a property patch sent in one commit (RFC 021 section 3): notes are written as full text, with a prepend or an append computed against the replica; tags are sent by identifier; and a checklist replacement deletes the existing items and creates the new ones in the same commit. One outcome differs: a tag title that does not exist is an `invalid_input` error on the cloud backend, while the URL scheme ignores it. The checklist limit stands on both, although the cloud protocol would allow checking off or editing a single item; that waits for the tool surface review (RFC 021 section 3).

Three smaller gaps close with it. `schedule` accepts a reminder, so "tomorrow at nine" is one call rather than a schedule followed by an edit. `add project` accepts tags and a reminder in the CLI, as the MCP tool already did for tags. `projects --all` no longer doubles as a status filter: `--all` only lifts pagination, as on every other list, and `--status` chooses incomplete, completed, canceled, or any.

### 3. One set of rules

`core/change` holds what an edit and a schedule mean. A front end fills in a `change.Edit` or `change.Schedule` from its flags or parameters, and the result describes the change to the resolved item without naming a transport: the fields to set, add to, or clear. Each backend renders that description, the local one as URL parameters and the cloud one as a property patch (RFC 021 section 3, RFC 022 section 2). The rules live there once:

- A checklist change on a project is rejected.
- A rejected request is an input error: exit 1 in the CLI, `invalid_input` in the MCP server, and nothing is sent, neither a URL nor a commit.

One rule exists only because of the URL scheme, so it lives in the local renderer and not in `core/change`. A reminder travels inside the scheme's `when` parameter, so setting one also sends a day. The local renderer re-sends the day the item already has, keeps a This Evening todo in This Evening, and rejects an item with no scheduled day rather than silently moving it to today. On the wire a reminder is its own property, which is why the rule is not shared (RFC 021 section 3).

### 4. Batch creation

The JSON batch builder of `core/scheme`, the one path to features the single-item commands lack, covered only part of the URL scheme's `json` command. It gains project headings (a heading with its todos, the only way the URL scheme can create a heading; a project's children keep the order they were added in), reminders on todos and projects, checklist items with their own state, and on updates the `prepend-checklist-items`, `append-checklist-items`, and `heading-id` attributes.

Batch creation through the `json` command belongs to the local backend (RFC 022 section 2). The cloud backend has no such command and needs none: everything one logical operation creates travels in a single commit, a project with its initial todos or a todo with its checklist items (RFC 021 sections 1 and 3).

## Implementation Notes

- **Parsing.** The repeat codec of `core/replica` decodes a parsed object and has two small front ends: a reader for the property-list subset Things writes (dict, array, integer, real, string, booleans) and JSON for the replica (RFC 020 section 5). The series' rule reaches an instance through a join on `rt1_repeatingTemplate`.
- **Zero-based offsets.** `dy` and `mo` are zero-based in the rule and one-based in the summary. This was confirmed against stored next occurrences: a yearly rule with `mo` 2 and `dy` 13 recurs on March 14.
- **Reminder folding is shared.** The URL and JSON builders of `core/scheme` share one rule for folding a reminder into `when`, so both default a missing day to today and both reject someday and anytime.
- **Verified live.** Every write this RFC adds was executed against Things 3.24.1 on a scratch todo and project: the four checklist operations, notes prepend and clear, tags clear, a reminder on a todo and on a project, and `schedule` with `anytime`, which `update` accepts although the documentation lists it only for `add`. These were URL-scheme writes; the cloud backend's shapes go through the regime of RFC 021 section 6 before a real account is written to.
- **A checklist write does not touch the todo.** Things changes the checklist rows and the todo's item counts and leaves its modification date alone, so a verifier that waits for the modification date to advance reported every checklist-only edit as unconfirmed. In `core/verify` a todo now counts as changed when its modification date advanced or its checklist holds different items. Resolving a write target in `core/resolve` loads the checklist so that the resolved target is the state to compare against, and a verified write returns the todo with its checklist. The cloud backend does not poll: it reads the item back after the commit and compares it with the intended state property by property (RFC 021 section 4).
- **A schedule, move, or edit that changes nothing cannot be confirmed.** These are verified by a change against the previous state, and Things leaves the row untouched when the item is already in the requested state, so such a write reports `verified: false` like one that was dropped. A status write is verified by the status itself and does not have the problem. Telling the two apart needs the same comparison with the requested state for the other writes. This RFC left that for a later change, and the rewrite makes it: on both backends the change is compared with the item's current row before sending, and if nothing would change, nothing is sent and the result says so (RFC 021 section 3, RFC 022 section 3).
