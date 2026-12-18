# RFC 019: Things Cloud Sync and the Replica

Status: Implemented Author: @moonD4rk Date: 2026-12-16

## Summary

The cloud backend of RFC 018 reads an account by pulling its Things Cloud history and folding it into a local SQLite replica. This RFC defines the protocol client, the folding rules, when a sync runs, and the feasibility spike that must pass before anything else is built. Its central decision is that the replica uses the table and column names of the Things app's own database. The app's database is itself a materialization of the same history, so the mapping is close to one to one, and keeping the schema means the read model of RFC 009 and RFC 016 runs against the replica with its SQL unchanged. The same read model then serves the local backend (RFC 022), which reads the app's database directly.

Nothing about the protocol is documented by Cultured Code. Every statement below about the wire comes from the reference implementations listed in RFC 018 and is marked for confirmation where they disagree or are silent.

## Design

### 1. The protocol, as observed

Base URL `https://cloud.culturedcode.com/version/1`.

| Request | Purpose | Returns |
| --- | --- | --- |
| `GET /account/{email}` with `Authorization: Password {url-encoded password}` | Verify credentials, find the account's history | account status, `history-key` |
| `GET /history/{key}` | Read the head without fetching items | `latest-server-index`, `latest-schema-version`, `is-empty` |
| `GET /history/{key}/items?start-index={n}` | Pull commits from index `n` | a page of commits, `current-item-index`, schema version |
| `POST /history/{key}/commit?ancestor-index={n}` | Append a commit (RFC 021) | `server-head-index` |

Requests identify as the Mac app, as every reference implementation does: a `User-Agent`, a base64 `things-client-info` header with device metadata, and `App-Id`, `App-Instance-Id`, and `Schema` headers. The client keeps these in one module so a change is one edit.

There is no change notification for third parties. The app is woken by Apple push notifications tied to a registered device; the HTTP API is request and reply only.

### 2. History

A history is an append-only list of commits. Each commit is a map from an item's identifier to `{ t, e, p }`:

- `t`: 0 create, 1 modify, 2 delete.
- `e`: the entity kind with a version suffix, for example `Task6`, `Task7`, `ChecklistItem3`, `Area3`, `Tag4`, `Tombstone2`, `Settings3`. Old histories contain old versions. The reader dispatches on the name without its suffix, accepts every version it meets, and keeps an unknown kind in the raw log without failing.
- `p`: the properties. A create carries the full set. A modify is sparse: only the properties that changed.

A task, a project, and a heading are all `Task` entities, told apart by `tp`, as in the app's database.

Identifiers are Base58 strings of 21 or 22 characters and are the same values the app stores in its `uuid` columns.

### 3. The replica schema

The replica has six tables with the app's names: `TMTask`, `TMChecklistItem`, `TMArea`, `TMTag`, `TMTaskTag`, `TMAreaTag`. Each holds the columns the read model reads, plus the ones writes need to build and verify a commit. `TMSettings` is not replicated: the read model reads only the URL-scheme token from it.

Proposed mapping for `Task`. "Agreed" means the reference implementations give the key the same meaning; "to confirm" means they disagree, are silent, or the conversion is inferred.

| Wire | Column | Conversion | State |
| --- | --- | --- | --- |
| `tt` | `title` | text | agreed |
| `nt` | `notes` | note codec (section 4) | agreed |
| `tp` | `type` | integer | agreed |
| `ss` | `status` | integer | agreed |
| `sp` | `stopDate` | fractional seconds | agreed |
| `st` | `start` | integer | agreed |
| `sr` | `startDate` | day codec | agreed |
| `tir` | `todayIndexReferenceDate` | day codec | agreed |
| `dd` | `deadline` | day codec | agreed |
| `dds` | `deadlineSuppressionDate` | day codec | to confirm |
| `tr` | `trashed` | boolean | agreed |
| `ix` | `index` | integer | agreed |
| `ti` | `todayIndex` | integer | agreed |
| `cd` | `creationDate` | fractional seconds | agreed |
| `md` | `userModificationDate` | fractional seconds | agreed |
| `ar` | `area` | first element | agreed |
| `pr` | `project` | first element | agreed |
| `agr` | `heading` | first element | agreed |
| `tg` | rows in `TMTaskTag` | one row per element | agreed |
| `rt` | `rt1_repeatingTemplate` | first element | agreed |
| `rr` | `rt1_recurrenceRule` | repeat codec (section 4) | agreed |
| `icsd` | `rt1_instanceCreationStartDate` | day codec | to confirm |
| `icp` | `rt1_instanceCreationPaused` | boolean | to confirm (the references name it differently) |
| `icc` | `rt1_instanceCreationCount` | integer | to confirm |
| `acrd` | `rt1_afterCompletionReferenceDate` | day codec | to confirm |
| `sb` | `startBucket` | integer | to confirm (one reference reads it as the evening bit) |
| `ato` | `reminderTime` | time-of-day codec | to confirm |
| `lt` | `leavesTombstone` | boolean | agreed |

`ChecklistItem` maps `tt`, `ss`, `sp`, `ix`, `cd`, `md`, and `ts` (the owning task). `Tag` maps `tt`, `sh` (shortcut), `pn` (parent), and `ix`. `Area` maps `tt`, `ix`, and `tg` into `TMAreaTag`. A `Tombstone` names a deleted object in `dloid`; it and a delete action both remove the row.

Three columns the read model uses have no known wire counterpart and are the spike's first questions:

- `TMTask.rt1_nextInstanceStartDate`. Upcoming places a repeating series by it. If the wire does not carry it, the replica must compute it from the rule and the two reference dates, which RFC 017 left out of scope.
- `TMArea.visible`. No reference implementation reads a visibility property on an area.
- The newer recurrence representation that `Task7` adds beside `rr`, mirrored by the app's `repeater` column. The Go read model does not read it; the replica keeps it raw.

The replica adds two tables of its own:

- `sync_state`, one row: history key, next start index, head index, schema version, last successful sync.
- `raw_pages`, the fetched pages as received, one row per page. The codecs are reverse engineered and will have bugs; keeping the raw history lets a fix be applied by folding again instead of downloading again. Storing a page per row, not a commit per row, keeps the write count low (section 6).

### 4. Codecs

- **Day.** The wire sends a calendar day as Unix seconds at midnight UTC. The app stores `year<<16 | month<<12 | day<<7`. The replica stores the packed form so the SQL is unchanged. The sentinels of the Go implementation (0001-01-01 unset, 4001-01-01 decided per occurrence) are preserved.
- **Timestamp.** Fractional Unix seconds on both sides, stored as received. Sub-second precision is kept.
- **Notes.** Three forms occur: a legacy XML string, a full-text object, and a delta object whose patches replace a range at a UTF-8 byte offset. The codec applies deltas to the stored text and rejects a patch that would leave invalid UTF-8, falling back to marking the note as unreadable rather than storing a corrupt string. One reference implementation shipped a Unicode bug here; the test corpus includes multi-byte text on both sides of a patch.
- **Repeat rule.** The wire sends the rule as a JSON object with the two-letter keys RFC 017 documents for the property list. The replica stores that JSON as text in `rt1_recurrenceRule`. This is the one column whose content differs from the app's database, and the read model's decoder takes a parsed object so it is indifferent to the encoding.
- **Boolean.** The wire uses both `true`/`false` and `1`/`0`. Both are accepted.

### 5. Folding

For each commit in order, for each item: a create inserts the row, a modify updates only the columns present in `p`, a delete or tombstone removes the row. A modify for a row that does not exist is recorded and skipped, never guessed into a create.

A page is folded in memory first: successive commits to the same item collapse into one final state, and each affected row is written once. The page's rows, its `raw_pages` row, and the advanced cursor are written in one transaction, so an interrupted sync resumes exactly after the last committed page and never applies a page twice.

### 6. When a sync runs

| Moment | What happens |
| --- | --- |
| First use | Full sync from index 0, page by page, chained through the Durable Object alarm so each invocation stays inside the platform limits. Tools answer `execution_failed` with a progress message until it completes. |
| Before a read tool | Incremental sync from the cursor. With no new commits this is a single request. Skipped when the previous sync finished within a short freshness window, so a burst of tool calls does not become a burst of requests. |
| After a write | Sync to the head the commit returned (RFC 021). |

There is no periodic polling. None of the reference implementations poll, and syncing on demand gives fresher answers at lower cost.

Failures:

- A start index beyond the head is reported by one reference as an HTTP 500. The client re-reads the head and corrects the cursor rather than retrying blindly.
- A changed history key means the account was reset. The replica is cleared and rebuilt.
- Credentials of another account must not reach a replica built for the first one, since the history key alone reads and writes a history. The replica keeps a digest of the email it was synced with, never the email. When the digest differs, the sync asks the service for the account's history key before anything else, a freshness skip included, and rebuilds the replica if the key differs; the same key, as after a change of email, only updates the digest.
- A schema version above the highest validated one does not stop reads. It disables writes (RFC 021) and is logged.
- An authentication failure is surfaced as it is; the service never retries a rejected password.

Platform limits that shape this design, to be measured rather than assumed: on the Workers free plan a request may make 50 subrequests and a Durable Object may write 100,000 rows a day; the free-plan CPU allowance for a Durable Object is not stated clearly in the documentation. Amendment 3 measures them on a deployment.

### 7. The feasibility spike

The spike is the first thing built and it gates the rest. It issues only `GET` requests, so it is safe to run against a real account.

| Question | Passes when |
| --- | --- |
| How large is a real history? | Commits, pages, bytes, wall time, CPU time, and rows written for a full sync are measured, and a full sync fits the free plan or the amount by which it does not is known. |
| Is the mapping complete? | After a sync, every replicated column of every row equals the same column in the Things database on a Mac signed in to the same account. Differences are listed per column. |
| What is unmapped? | A histogram of entity kinds and property keys across the whole history shows no key that is absent from section 3 without a recorded decision. |
| Where does the next occurrence come from? | `rt1_nextInstanceStartDate` is either found on the wire or reproduced by a computation that matches the Mac database for every series in the account. |
| What does freshness cost? | The latency of a no-change sync is measured from a Worker. |

The comparison against the Mac database is automated: a script dumps both sides to canonical JSON and diffs them. This repository's own Go library reads the Mac side.

A real history is private data. It is never committed. Fixtures in the repository come from a disposable account or are synthesized.

## Implementation Notes

- Order: wire types and identifiers, protocol client with recorded-response tests, codecs with property tests, folding, the sync loop, then the spike scripts.
- The protocol client records the shape of every response it parses in tests ("tapes"), so a change in Things Cloud fails a test with a readable diff.
- A fault-injection test interrupts a sync at random page boundaries and asserts that the cursor sits at the last committed page, that no row is applied twice, and that the final replica equals a clean single-pass sync.
- Nothing migrates the sync tables (`sync_state`, `raw_pages`, `sync_issues`). Each is compared with the statement that creates it, as SQLite keeps it, and a replica whose tables another version shaped is emptied and downloaded again (2026-12-18). Before that an older replica failed on every call, and a Durable Object's storage cannot be reset without new code.
- The spike's results are appended to this RFC as an amendment, and the "to confirm" rows of section 3 are resolved there before RFC 020 starts.

## Amendment 1: Spike Results on the Test Account (2026-12-17)

The spike ran against a disposable account, populated from the Things app (3.25, history schema 301) in a macOS virtual machine through the URL scheme, AppleScript, and the app's own interface. The history holds 12 commits and 104 changes: creates and modifications of to-dos, projects, headings, checklist items, an area with a tag, a nested tag, four repeating series, edits of existing notes, completion, cancellation, moves to the Trash, and emptying the Trash.

| Question | Result |
| --- | --- |
| How large is a real history? | Not yet measured on a real account. The test history is 45 KB in five pages. A Durable Object under local workerd synced its first two commits (36 KB) in 1.4 s and wrote 433 rows, because the five indexes on `TMTask` make one task cost about eight row writes. |
| Is the mapping complete? | Yes, for everything the test account holds: every replicated column of every row equals the app's database, including the 15 modifications, three note patches across multi-byte text, the area and its tag, the nested tag, the four series, and the deletes that emptied the Trash. The comparison reports a planted difference in any column. |
| What is unmapped? | Nothing. Every key is mapped or deliberately ignored (`xx`, `dl`, `rmd`, and the `Settings` and `Command` entities). |
| Where does the next occurrence come from? | Not from a wire key: the app sets a series' next start day to the template's `tir`. The replica derives `rt1_nextInstanceStartDate` from it as a generated column, and it matches the app for a weekly series, a monthly series with deadlines and a reminder, and an after-completion series both waiting and after its instance was completed. |
| What does freshness cost? | A no-change sync is one request: 225 to 280 ms of wall time from Node and from local workerd, with 3 rows read and 2 written in the Durable Object. Not yet measured from Cloudflare's network. |

Resolved rows of section 3:

- `sb` is `startBucket`, and 1 is This Evening.
- `ato` is `reminderTime`, sent as seconds after midnight: 09:30 arrives as 34200 and is stored as 635437056, and a midnight reminder arrives as 0 and is stored as 0.
- `icsd`, `icc`, and `acrd` hold the values the app stores, confirmed with values other than their defaults. `rr` carries the keys of the app's property list, and a series with deadlines sends `dd` as 4001-01-01.
- `dds`, `icp`, `do`, and `lai` match the app, but only at their defaults.

Protocol observations:

- A start index beyond the head and an unknown history key both return HTTP 400, not 500. The client treats 400, 404, 410, and 500 alike: it re-reads the head and compares the cursor before rebuilding.
- History requests carry no `Authorization` header: the history key alone reads the history.
- A page's cursor advances by the number of commits it holds, and the sync is at the head when the cursor reaches `current-item-index`.
- The app batches changes: one URL-scheme `json` command of 20 items, and a burst of AppleScript edits, each arrive as one commit.
- A new note arrives in the full-text form, and an edit of an existing note as patches. An empty note is `''` on both sides.
- Emptying the Trash sends one delete (`t: 2`, no properties) for every item it removes, the to-dos of a trashed project included, so the fold never infers a cascade.
- Every identifier in this history is canonical Base58.
- The Go fixture holds an older waiting series whose next start day is 2040-01-01; the app now stores NULL for a waiting series, and the read model already places a series without a next occurrence last.

One decision differs from section 4: a note patch that does not apply keeps the previous text and records a `sync_issues` row instead of marking the note unreadable. The raw page keeps the original, so a corrected codec applies it on the next refold. Changing the replica's format to add the generated column exercised this path: the next sync refolded the four stored pages and fetched only the head.

What remains open, and what closes it:

| Open question | Needs |
| --- | --- |
| `dds`, `icp`, `do`, and `lai` away from their defaults | A dismissed deadline, a paused series, a deadline lead time, and a reminder interaction |
| The size and cost of a real history | A GET-only run of the spike on a real account, by its owner |
| Latency from Cloudflare's network | A deployment, deferred to the end of the rewrite |

## Amendment 2: A Real Account (2026-12-17)

Once every gate of RFC 021 had passed, the replica was run against a real account at its owner's request, read-only apart from the single create of gate 5, and compared with the app's database on a Mac signed in to the same account.

| Question | Result |
| --- | --- |
| How large is a real history? | 13,687 commits in 9 pages, 7.4 MB of JSON. A first sync from Node took about 6 s and left a 9.6 MB replica. |
| Is the mapping complete? | Every replicated column of 5,527 tasks, 195 checklist items, 7 areas, 91 tags, and 915 task tags equals the app's database, except two notes (below). `dds`, `icp`, and `lai` now match away from their defaults; `do` has still been seen only at its default. |
| Where does the next occurrence come from? | Ten paused series added a rule: the app clears `rt1_nextInstanceStartDate` while a series is paused (`icp`) and keeps `tir`. The generated column does the same, and `replicaVersion` 3 refolds existing replicas. |
| Which unit do note patches count? | UTF-8 bytes. All 5,979 full texts carry a matching checksum. Of 464 edits sent as patches, 462 apply at UTF-8 byte offsets, 268 of the 270 that touch non-ASCII text among them; at UTF-16 or code-point offsets only 301 would. |

The two patches that fail were computed by the app against a text the history never held: the app's own note matches the patch's checksum, but no earlier change yields the text the patch expects. The replica keeps the earlier text, records the issue, and refuses writes to those two items, as Amendment 1 decided.

Still open: latency from Cloudflare's network and the cost of a first sync of a real history inside a Durable Object, both waiting for a deployment. Amendment 3 answers both.

## Amendment 3: A Real Account on Cloudflare (2026-12-17)

Amendment 2 left two questions for a deployment. The Worker was deployed to its owner's Cloudflare account on the Workers free plan, read-only, and measured with the Durable Object's own counters and Cloudflare's invocation logs, first with the test account and then with the real account of Amendment 2.

| Question | Result |
| --- | --- |
| What does a first sync of a real history cost in a Durable Object? | 13,687 commits in 7 pages (7.4 MB) folded in one invocation: 661 ms of CPU, 5.7 s of wall time, 200,687 rows read, and 47,604 rows written. The invocation was not stopped. The Node replica of Amendment 2 holds 9 pages because two later syncs added small ones. |
| Does it build the same replica? | The row counts equal the Node replica's: 5,527 tasks, 195 checklist items, 7 areas, 91 tags, 915 task tags, and the same two note issues. |
| What does a tool call cost? | CPU in the object: median 5 ms, 90th percentile 13 ms, at most 67 ms; in the Worker in front of it, at most 3 ms. Rows read, as billed: about 5,600 for `today`, `inbox`, `anytime`, and `list_projects`, which scan the task table once; about 11,400 for `upcoming` and `someday`; 565 for `logbook`; 40 to 210 for areas and tags; and 23,000 for a search. Rows written: 2, the sync's cursor. |
| How long does a tool call take? | 210 to 320 ms end to end, about 200 ms of it the sync that precedes every call. |

The free plan documents 10 ms of CPU per Worker invocation, and the Durable Object limits list 30 s per request without naming a plan; the object ran 661 ms without being stopped. The first sync's seven pages fit one invocation of 25 pages, so the chain of alarms of section 6 was not needed for this account; it stays for larger histories and for a stricter limit.

The plan's daily allowances bind before its CPU limit. The 5 million rows read allow about 900 view calls or 200 searches a day for this account, and the 100,000 rows written allow two first syncs. Every row a statement scans is billed, `COUNT(*)` included.
