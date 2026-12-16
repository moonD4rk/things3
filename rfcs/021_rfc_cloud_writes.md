# RFC 021: Writes as Things Cloud Commits

Status: Draft Author: @moonD4rk Date: 2026-12-16

## Summary

In the Go implementation a write is a URL handed to the Mac app, fire and forget, confirmed by polling the database. The local backend keeps that path (RFC 022). On the cloud backend of RFC 018 a write is a commit appended to the account's Things Cloud history. That is more capable than the URL scheme and confirmable with certainty, and it is also the one place where this project can damage a user's data: a malformed commit is synced to every device, has crashed the Mac app in other projects, and cannot be removed. This RFC defines the commit protocol, limits writes to a closed set of shapes captured from the native app, maps the existing six write tools onto them, and sets the test regime that must pass before a real account is written to.

## Design

### 1. The commit

`POST /history/{key}/commit?ancestor-index={head}` with a body mapping item identifiers to `{ t, e, p }` (RFC 019), and the same client headers as reads plus the schema version. The response carries the new `server-head-index`.

- One tool call is one commit. Everything a logical operation changes travels together: a new todo and its checklist items are one commit, not several.
- An identifier appears at most once in a commit. The body is a map, so a second operation on the same item would silently replace the first.
- A stale ancestor is rejected with a conflict. The service then syncs, resolves the target again, re-evaluates the change against the new state, and retries once. A second conflict is reported as `execution_failed`. It never resends the original payload blindly, because the item may have changed underneath it.
- Writes run inside the Durable Object, which handles one event at a time, so two tool calls cannot race each other.

### 2. A closed set of shapes

No code path assembles a payload freely. Each operation has a builder that emits one exact shape, and each shape is captured from the native app.

Capturing needs no traffic interception: an action performed in the app on the disposable account appears in the history, and the item read back from it is exactly what the app wrote. The captures are committed as golden files and every builder is tested against them for key set, value types, and null placement.

Rules every builder obeys, each taken from a failure another project documented:

- Identifiers are generated as canonical Base58 from 16 random bytes and validated before a commit is sent. A non-canonical identifier is the bug that poisoned histories elsewhere.
- A create carries the complete property set the app writes, with `md` null. A modify carries only what changes, with `md` set to now.
- Timestamps keep fractional seconds.
- The start state follows the app: Inbox `st=0`; Anytime `st=1` with no dates; Today `st=1` with `sr` and `tir` at today's midnight UTC; Someday `st=2` with no dates; a future date `st=2` with `sr` and `tir` at that day. A heading is always `st=1`, and an item created inside a project, heading, or area starts at `st=1`.
- The entity kind and schema version written are the ones validated in section 6, never a guess at the newest.

The service refuses to write when the server reports a schema version above the validated one, and reports why. Reads continue (RFC 019).

### 3. Operations in the first version

The six write tools keep their names and parameters. What changes is how they are carried out.

| Tool | Commit |
| --- | --- |
| `add_todo` | Create one `Task` (`tp=0`), plus one `ChecklistItem` per checklist entry |
| `add_project` | Create one `Task` (`tp=1`), plus one `Task` per initial todo |
| `complete` | Modify `ss` and `sp`: complete, cancel, or reopen |
| `schedule` | Modify `st`, `sr`, `tir`, and optionally `ato` |
| `move` | Modify `pr` or `ar`, clear `agr`, and set `st` where the destination requires it |
| `edit` | Modify `tt`, `nt`, `dd`, `ato`, `tg`, and the checklist |

Decisions that differ from the URL scheme:

- **Notes are written as full text**, never as a delta. Prepending and appending are computed against the replica and sent as the whole note.
- **Tags are sent by identifier.** A tag title that does not exist is now an `invalid_input` error. The URL scheme dropped it silently.
- **A checklist replacement** deletes the existing items and creates the new ones in one commit.
- **A no-op is detected before sending.** The change is compared with the replica row; if nothing would change, nothing is committed and the result says so. This removes the case where the Go implementation could not tell a dropped write from one that changed nothing.

`internal/change` is ported with one adjustment: a tool's parameters still become a `change.Edit` or `change.Schedule`, but the result describes the change without naming a transport, and each backend renders it. The cloud renderer produces a property patch; the local one produces URL parameters (RFC 022). The rules stay in that one place. The rule that a reminder re-sends the item's day moves into the local renderer, because on the wire a reminder is its own property.

Still refused, as today: trashed items and repeating templates as write targets (`ReadOnlyError`). Additionally, any change to a recurrence rule is refused, and so is any write to an item whose history uses a recurrence form that has not been validated.

Not in the first version, although the protocol allows them: trash and restore, move to Inbox, creating tags and areas, checking off or editing a single checklist item, and reordering. They arrive after the tool surface review (RFC 020), each with its own captured shape.

### 4. Verification

A commit returns the new head. The service syncs to that head, reads the item back from the replica, and compares it with the intended state property by property. `verified` in the tool result keeps its meaning and is now deterministic: there is no polling budget and no timeout.

A mismatch after a successful commit is reported as `verified: false` together with the differing properties. It means another client changed the item in the same instant or the app normalized the value, and it is logged with the payload so the shape can be re-examined.

### 5. The write switch

Writes are off by default (`THINGS_WRITES`). With the switch off, only the read tools and `open` are registered (the cloud `open` returns a link and changes nothing), which is the `--read-only` behavior of the Go server made the default. A deployment is read-only until its owner turns writes on.

### 6. The regime before a real account

In order, each a gate for the next:

1. **Identifier tests.** Property and fuzz tests: every 16-byte value round-trips and encodes canonically, the validator accepts nothing that does not decode to exactly 16 bytes, and no input makes the decoder throw.
2. **Shape tests.** Every builder against its native capture (section 2).
3. **Sync fault injection.** The test of RFC 019, because verification depends on the sync being correct.
4. **Soak on a disposable account.** A driver performs every operation repeatedly, including identifiers with leading zero bytes, and verifies each through the service. The native app, signed in to the same disposable account, must then sync, open every touched item, survive a quit and relaunch, and show the expected state. A separate macOS user account keeps this away from real data.
5. **The real account.** Only after the soak passes: back up the local Things database, turn writes on, start with a single create, and confirm it in the app.

The validated pair of entity kind and schema version is recorded with the date and the app version, and section 2 pins writes to it.

## Implementation Notes

- Order: identifier module and its tests, capture tooling and golden shapes, builders, `change` port, commit with conflict handling, verification, tool wiring, the soak driver.
- A core-level dry run returns the payload a tool call would send without committing. It backs the shape tests and is not exposed as a tool parameter.
- The capture tool reads the disposable account's history and extracts the commits the app made after a marked point. Captures are scrubbed of titles and notes before they are committed.
- This RFC covers only the shapes listed in section 3. Adding an operation means adding a capture, a builder, a shape test, and a soak step in the same change.
- Findings reused from the reference implementations (RFC 018), in particular the crash investigations in `arthursoares/things-cloud-sdk`, are credited where they shaped a rule.
