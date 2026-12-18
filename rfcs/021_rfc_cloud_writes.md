# RFC 021: Writes as Things Cloud Commits

Status: Implemented Author: @moonD4rk Date: 2026-12-16

## Summary

In the Go implementation a write is a URL handed to the Mac app, fire and forget, confirmed by polling the database. The local backend keeps that path (RFC 022). On the cloud backend of RFC 018 a write is a commit appended to the account's Things Cloud history. That is more capable than the URL scheme and confirmable with certainty, and it is also the one place where this project can damage a user's data: a malformed commit is synced to every device, has crashed the Mac app in other projects, and cannot be removed. This RFC defines the commit protocol, limits writes to a closed set of shapes captured from the native app, maps the existing six write tools onto them, and sets the test regime that must pass before a real account is written to.

## Design

### 1. The commit

`POST /history/{key}/commit?ancestor-index={head}` with a body mapping item identifiers to `{ t, e, p }` (RFC 019), and the same client headers as reads plus the schema version. The response carries the new `server-head-index`.

- One tool call is one commit. Everything a logical operation changes travels together: a new todo and its checklist items are one commit, not several.
- An identifier appears at most once in a commit. The body is a map, so a second operation on the same item would silently replace the first.
- A stale ancestor is rejected with a conflict. The service then syncs, resolves the target again, re-evaluates the change against the new state, and retries once. A second conflict is reported as `execution_failed`. It never resends the original payload blindly, because the item may have changed underneath it.
- Writes run one at a time. A Durable Object may interleave events while a request is in flight, so the writer queues writes itself, and each renders against a replica that already holds the one before.

### 2. A closed set of shapes

No code path assembles a payload freely. Each operation has a builder that emits one exact shape, and each shape is captured from the native app.

Capturing needs no traffic interception: an action performed in the app on the disposable account appears in the history, and the item read back from it is exactly what the app wrote. The captures are committed as golden files and every builder is tested against them for key set, value types, and null placement.

Rules every builder obeys, each taken from a failure another project documented:

- Identifiers are generated as canonical Base58 from 16 random bytes and validated before a commit is sent. A non-canonical identifier is the bug that poisoned histories elsewhere.
- A create carries the complete property set the app writes. A modify carries only what changes, with `md` set to now. The captures show the app setting `md` on a create as well, a moment after `cd`; one reference sends it null, which the app also accepts, and the builders follow the captures.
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
| `complete` | Modify `ss` and `sp`: complete, cancel, or reopen; closing a project also archives its open headings |
| `schedule` | Modify `st`, `sr`, `tir`, `sb`, and `ato`, which a schedule without a reminder clears |
| `move` | A to-do: set `pr` or `ar` and clear the other two of `pr`, `ar`, `agr`, and set `st=1` when it leaves the Inbox. A project: set `ar` |
| `edit` | Modify `tt`, `nt`, `dd` with `tir`, `ato`, and `tg`; delete and create `ChecklistItem` objects |

Decisions that differ from the URL scheme:

- **Notes are written as full text**, never as a delta. Prepending and appending are computed against the replica and sent as the whole note.
- **Tags are sent by identifier.** A tag title that does not exist is now an `invalid_input` error. The URL scheme dropped it silently.
- **A checklist replacement** deletes the existing items and creates the new ones in one commit.
- **A no-op is detected before sending.** The change is compared with the replica row; if nothing would change, nothing is committed and the result says so. This removes the case where the Go implementation could not tell a dropped write from one that changed nothing.

`internal/change` is ported with one adjustment: a tool's parameters still become a `change.Edit` or `change.Schedule`, but the result describes the change without naming a transport, and each backend renders it. The cloud renderer produces a property patch; the local one produces URL parameters (RFC 022). The rules stay in that one place. The rule that a reminder re-sends the item's day moves into the local renderer, because on the wire a reminder is its own property.

Still refused, as today: trashed items and repeating templates as write targets (`ReadOnlyError`). Additionally, any change to a recurrence rule is refused, and so is any write to an item whose history uses a recurrence form that has not been validated. In the first version that is every to-do of a repeating series, occurrences included: completing an occurrence of a series that repeats after completion also moves its template, which only the app computes.

Not in the first version, although the protocol allows them: trash and restore, move to Inbox, creating tags and areas, checking off or editing a single checklist item, and reordering. They arrive after the tool surface review (RFC 020), each with its own captured shape.

### 4. Verification

A commit returns the new head. The service syncs to that head, reads the item back from the replica, and compares it with the intended state property by property. `verified` in the tool result keeps its meaning and is now deterministic: there is no polling budget and no timeout.

A mismatch after a successful commit is reported as `verified: false` together with the differing properties. It means another client changed the item in the same instant or the app normalized the value, and it is logged with the names of the differing properties, never their values, so the shape can be re-examined without item content reaching a log.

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
- A core-level dry run returns the payload a tool call would send without committing. It backs the shape tests and is not exposed as a tool parameter; the command line offers it as `--dry-run` (RFC 023).
- The capture tool reads the disposable account's history and extracts the commits the app made after a marked point. Captures are scrubbed of titles and notes before they are committed.
- This RFC covers only the shapes listed in section 3. Adding an operation means adding a capture, a builder, a shape test, and a soak step in the same change.
- Findings reused from the reference implementations (RFC 018), in particular the crash investigations in `arthursoares/things-cloud-sdk`, are credited where they shaped a rule.
- As built: the renderer is `src/core/commit/`. `shapes.ts` holds the builders and the validated pair (`Task7` and `ChecklistItem3` on schema 301, captured from ThingsMac/32500508 on 2026-12-16); `render.ts` turns a change into a plan, `compare.ts` compares a commit with the replica, and `CloudWriter` in `writer.ts` carries a write out. `CloudBackend` takes the commit client only when `THINGS_WRITES=1`, in the Worker and in the Node command alike.
- As built: the shape tests compare each create with the app's own creates in the tapes, value for value apart from timestamps and `ti`, the position in Today, which the builder leaves at 0 where the app sets it as it sorts Today; the CRC-32 of non-ASCII notes is included. Modifies are checked by key only: every key a modify can carry is one the app's modifies carry, or one of three the reference clients wrote live, `sb`, `pr`, and `agr`. Values no capture shows yet are left for the soak to confirm: a full-text note (`t: 1`) in a modify, where the app sends patches; nulls for `sr`, `tir`, `dd`, `ato`, and `sp`; an empty `ar`; and the delete of a checklist item, which follows the app's delete of a task.
- As built: `tir`, the day an item enters Today, is its start day or else its deadline, the earlier of the two when both are set, as every capture shows. A new to-do goes after the last to-do of its place and a new project before the first project of its area, as the app's URL scheme places them; checklist lines are 1000 apart.
- As built: the commit is `POST /history/{key}/commit?ancestor-index={head}&_cnt=1` with `Content-Type: application/json; charset=UTF-8` and `Push-Priority: 5`, as the references send it. HTTP 409 is the conflict. A request that fails without an answer is not sent again: the writer syncs and looks for the commit in the replica, and reports success only if it is there.
- As built: verification and the no-op check are one comparison. Each property of the commit is decoded with the codec the sync folds it with and compared with the replica's column; a commit of modifies whose every property already holds, apart from `md`, is not sent. The checks of RFC 022 run first, so an item already as asked is not rendered as a change at all.
- As built: tags resolve by exact title first, then by a title that differs only in case. On the cloud, titles and checklist lines must be one line, and the URL scheme's length limits apply as they do locally. A project closes only once its to-dos are closed, as the URL scheme also requires.
- As built: `pnpm soak` is the driver of gate 4. It refuses an account without an area titled `things3 soak`, writes only inside it, gives every other new identifier a leading zero byte, and stops at the first write that does not verify. On 2026-12-17 it passed two rounds on the disposable account: 54 writes, each verified through the service, and 22 identifiers, every other one with a leading zero byte; the replica recorded no sync issue. The Things app on the same account then synced and showed both projects and their todos as the run left them, before and after a quit and relaunch: the notes with emoji and CJK text, the tag, and the completed and canceled states. Gate 4 has passed.
- As built: gate 5 passed the same day. After a backup of the app's database, a single create in a real account (a to-do with a note, in the Inbox) verified through the service and reached the Things app on a Mac signed in to that account within 30 seconds; the app sent no commit of its own in reply.
- As built: a modify carries only what changes. After rendering, each property is compared with the replica and dropped when it already holds, as is a modify left with nothing but `md`; a commit left empty is not sent. This also keeps the uncaptured null forms above out of most commits. A move sets `ix`, placing a to-do after the last one of its destination and a project before the first of its area, as creates are placed.
- As built: before every commit, including the one after a conflict, the target is read again and every object the commit points at is checked against the replica: projects, headings, and to-dos must exist and be neither in the Trash nor part of a repeating series, areas and tags must exist. A to-do in a project or heading that is in the Trash, or in a repeating project, is refused, since moving it would restore it and changing it would change a series.
- As built: an item with a row in `sync_issues`, or with a checklist line that has one, is refused, because the replica's copy of it may be out of date and a note or tag edit built on it would overwrite the real one. The replica must also hold the whole history: a writer that finds it behind syncs once, and refuses if it is still behind.
- As built: a commit whose answer is lost (a timeout, a dropped connection, or a server error) is looked for after a sync. One created object proves it landed, since a commit is applied whole; a commit of modifies must read back whole. Otherwise the result says the change may still have been made and to look before retrying, because a retry of a create makes a second item. Amended 2026-12-18: a status of 500 or above was first taken as a refusal, with a hint to retry, but a gateway can fail after the commit is applied. Only a client error settles a refusal now.
- As built: days outside 1970-01-01 to 4000-12-31 are refused for `when` and `deadline`, since the app reads 0001-01-01 and 4001-01-01 as markers, and text with an unpaired surrogate or a NUL is refused everywhere; both rules apply on both backends.
