# RFC 009: Domain Model and Read Queries

Status: Specification (implemented in Go through v0.6.0; TypeScript port tracked in RFC 018) Author: @moond4rk Date: 2026-03-08 Revised: 2026-12-16 (TypeScript rewrite, RFC 018)

## Summary

This RFC specifies what a read returns and what a read can ask for: the domain types (`Todo`, `Project`, `Heading`, `Area`, `Tag`, `ChecklistItem`, and `Item` for lists that mix todos and projects), the fields of `TaskFilter` that select and order rows, and what is loaded along with a row. It began as the redesign that replaced a union task type and its single query builder with one type per concept. RFC 015 (effective containers, sentinel dates, one clock, opt-out scopes), RFC 016 (a view is one filter plus one order), and RFC 017 (the repeat rule) amended it. This revision folds those amendments in, so the text describes the behavior the Go implementation had at v0.6.0, and it removes everything that was specific to the Go library's public API.

In the TypeScript rewrite this layer is `core/readmodel`, to be ported with its behavior unchanged (RFC 018, RFC 020). The Go query builders that sat on top of it, and the `Client` entry point they hung from, are not ported in the first version (section 8).

## Design

### 1. Principles

1. **One type per concept.** A todo, a project, and a heading share one table (`TMTask`) but never one type. Nothing asks a caller to check a type field before reading a property.
2. **Flat objects.** An object holds its own data only. A project carries no list of todos, an area no list of projects, a tag no list of anything.
3. **Parents inline.** An upward relationship is the parent's identifier and title on the child, filled from the joins of the same query at no extra cost.
4. **Children by query.** A downward relationship is a separate query with a relationship filter (section 4).
5. **Effective containers.** A todo reports where it lives in the app, not what its row stores (RFC 015). The database leaves `project` and `area` NULL on a todo under a heading, and `area` NULL on anything inside a project. The read model resolves both, and the filters test the same resolved values.
6. **Live items by default.** A query returns items that are neither in the Trash nor repeating templates unless a scope says otherwise (RFC 015).
7. **`start` is always present.** Inbox is a real value, not an absence, so the start bucket is never optional.
8. **Time naming.** An instant ends in `At` (`createdAt`, `completedAt`). A calendar day or a time of day keeps its semantic name (`startDate`, `deadline`, `reminder`).
9. **The word is "todo".** Never "to-do", and never "task" for the todo concept. "Task" names only the shared table and its filter.

### 2. Domain types

Property names are lowerCamelCase. Three value types are used by name only: `CalendarDay` (a day, with no time and no zone), `TimeOfDay` (an hour and a minute, with no date and no zone), and `Timestamp` (an instant, kept at microsecond precision). How each is represented is settled in implementation. "Optional" means the property is absent when there is no value. In a Source column a bare column name is a column of `TMTask`.

#### 2.1 Enumerations

| Enumeration | Value | Stored integer | Column |
| --- | --- | --- | --- |
| Status | `incomplete` | 0 | `TMTask.status`, `TMChecklistItem.status` |
| Status | `canceled` | 2 |  |
| Status | `completed` | 3 |  |
| Start bucket | `inbox` | 0 | `TMTask.start` |
| Start bucket | `anytime` | 1 |  |
| Start bucket | `someday` | 2 |  |
| Task type | `todo` | 0 | `TMTask.type` |
| Task type | `project` | 1 |  |
| Task type | `heading` | 2 |  |

The values are the strings the tools and the CLI show. An item is open when its status is `incomplete` and closed when it is `completed` or `canceled`. A stored status or start bucket outside the table is reported as `unknown` and does not fail the read.

The column `TMTask.startBucket` is not the start bucket. It marks a todo in the This Evening section of Today (`evening` below). The start bucket is `TMTask.start`.

#### 2.2 Todo

| Property | Type | Meaning | Source |
| --- | --- | --- | --- |
| `uuid` | string | The item's identifier, as the app stores it. | `uuid` |
| `title` | string | The title; empty when the row has none. | `title` |
| `status` | Status | Open, completed, or canceled. | `status` |
| `notes` | string, optional | The note text, as stored. | `notes` |
| `start` | Start bucket | Inbox, Anytime, or Someday. | `start` |
| `areaUUID`, `areaTitle` | string, optional | The effective area: the todo's own, else its project's, else the area of its heading's project. | Join on the first of `area`, the project's `area`, the heading's project's `area` that is set |
| `projectUUID`, `projectTitle` | string, optional | The effective project: the todo's own, else its heading's. | Join on `project`, else on the heading's `project` |
| `headingUUID`, `headingTitle` | string, optional | The heading the todo is filed under. | Join on `heading` |
| `tags` | list of string, optional | The titles of the todo's own tags, in the tags' order. | `TMTaskTag`, `TMTag` (section 7) |
| `checklist` | list of `ChecklistItem`, optional | The checklist, in its own order. Loaded only on request (section 7). | `TMChecklistItem` |
| `startDate` | `CalendarDay`, optional | The scheduled day. For a repeating template it is the next occurrence. | `startDate`; for a template `rt1_nextInstanceStartDate` |
| `deadline` | `CalendarDay`, optional | The due day. | `deadline` |
| `reminder` | `TimeOfDay`, optional | The reminder time on the scheduled day. | `reminderTime` |
| `createdAt` | `Timestamp` | When the item was created. | `creationDate` |
| `modifiedAt` | `Timestamp` | When the user last changed the item. The creation instant when the row records no modification. | `userModificationDate`, else `creationDate` |
| `completedAt` | `Timestamp`, optional | When the item was completed. Present only while the status is `completed`. | `stopDate` |
| `canceledAt` | `Timestamp`, optional | When the item was canceled. Present only while the status is `canceled`. | `stopDate` |
| `trashed` | boolean | The item itself is in the Trash. Trashing a project does not set it on the project's todos. | `trashed` |
| `evening` | boolean | The todo is in the This Evening section of Today. | `startBucket` equals 1 |
| `repeating` | boolean | The item belongs to a repeating series, as a generated copy or as the template. | `rt1_repeatingTemplate` or `rt1_recurrenceRule` is set |
| `template` | boolean | The item is the template of a series: the hidden row that schedules it. It is never actionable and never a write target. | `rt1_recurrenceRule` is set |
| `repeat` | `Repeat`, optional | The rule of the series the item belongs to (section 2.8). | Own `rt1_recurrenceRule`, else the template's |

#### 2.3 Project

| Property | Type | Meaning | Source |
| --- | --- | --- | --- |
| `uuid` | string | The item's identifier, as the app stores it. | `uuid` |
| `title` | string | The title; empty when the row has none. | `title` |
| `status` | Status | Open, completed, or canceled. | `status` |
| `notes` | string, optional | The note text, as stored. | `notes` |
| `start` | Start bucket | Inbox, Anytime, or Someday. | `start` |
| `areaUUID`, `areaTitle` | string, optional | The area the project is in. A project carries its area itself. | Join on `area` |
| `tags` | list of string, optional | The titles of the project's own tags, in the tags' order. | `TMTaskTag`, `TMTag` (section 7) |
| `startDate` | `CalendarDay`, optional | The scheduled day. For a repeating template it is the next occurrence. | `startDate`; for a template `rt1_nextInstanceStartDate` |
| `deadline` | `CalendarDay`, optional | The due day. | `deadline` |
| `reminder` | `TimeOfDay`, optional | The reminder time on the scheduled day. | `reminderTime` |
| `createdAt` | `Timestamp` | When the project was created. | `creationDate` |
| `modifiedAt` | `Timestamp` | When the user last changed the project. The creation instant when the row records no modification. | `userModificationDate`, else `creationDate` |
| `completedAt` | `Timestamp`, optional | When the project was completed. Present only while the status is `completed`. | `stopDate` |
| `canceledAt` | `Timestamp`, optional | When the project was canceled. Present only while the status is `canceled`. | `stopDate` |
| `trashed` | boolean | The project is in the Trash. | `trashed` |
| `repeating` | boolean | The project belongs to a repeating series, as a generated copy or as the template. | `rt1_repeatingTemplate` or `rt1_recurrenceRule` is set |
| `template` | boolean | The project is the template of a series. It is never actionable and never a write target. | `rt1_recurrenceRule` is set |
| `repeat` | `Repeat`, optional | The rule of the series the project belongs to (section 2.8). | Own `rt1_recurrenceRule`, else the template's |

A project has no project or heading of its own, no checklist, and no `evening` flag.

#### 2.4 Heading

| Property | Type | Meaning | Source |
| --- | --- | --- | --- |
| `uuid` | string | The heading's identifier. | `uuid` |
| `title` | string | The title; empty when the row has none. | `title` |
| `projectUUID`, `projectTitle` | string, optional | The project the heading belongs to. | Join on `project` |

A heading is organizational only. The model gives it no status, dates, notes, or tags.

#### 2.5 Area

| Property | Type | Meaning | Source |
| --- | --- | --- | --- |
| `uuid` | string | The area's identifier. | `TMArea.uuid` |
| `title` | string | The title; empty when the row has none. | `TMArea.title` |
| `tags` | list of string, optional | The titles of the area's tags, in the tags' order. | `TMAreaTag`, `TMTag` (section 7) |

Whether an area is visible is not a property. It can only be filtered on (section 5).

#### 2.6 Tag

| Property | Type | Meaning | Source |
| --- | --- | --- | --- |
| `uuid` | string | The tag's identifier. | `TMTag.uuid` |
| `title` | string | The title; empty when the row has none. | `TMTag.title` |
| `shortcut` | string, optional | The tag's keyboard shortcut. | `TMTag.shortcut` |

A tag's parent is not a property. It can only be filtered on (section 5).

#### 2.7 ChecklistItem

| Property | Type | Meaning | Source |
| --- | --- | --- | --- |
| `uuid` | string | The item's identifier. | `TMChecklistItem.uuid` |
| `title` | string | The title; empty when the row has none. | `TMChecklistItem.title` |
| `status` | Status | Open, completed, or canceled. | `TMChecklistItem.status` |
| `createdAt` | `Timestamp` | When the item was created. | `TMChecklistItem.creationDate` |
| `modifiedAt` | `Timestamp` | When the item was last changed; the creation instant when the row records no modification. | `TMChecklistItem.userModificationDate`, else `creationDate` |
| `completedAt` | `Timestamp`, optional | Present only while the status is `completed`. | `TMChecklistItem.stopDate` |
| `canceledAt` | `Timestamp`, optional | Present only while the status is `canceled`. | `TMChecklistItem.stopDate` |

The owning todo is not a property: checklist items are always read for one todo.

#### 2.8 Repeat

| Property | Type | Meaning | Source |
| --- | --- | --- | --- |
| `unit` | `day`, `week`, `month`, or `year` | The calendar unit the series counts in. | Rule key `fu`: 16, 256, 8, 4 |
| `every` | integer | The interval: every `every` units. At least 1. | Rule key `fa` |
| `afterCompletion` | boolean | The next occurrence is counted from the day the previous one was completed, not from a fixed schedule. | Rule key `tp` equals 1 |
| `until` | `CalendarDay`, optional | The last day of the series. Absent when it never ends. | Rule key `ed`; 4001-01-01 means never |
| `paused` | boolean | The user paused the series. It creates no occurrences. | `rt1_instanceCreationPaused`, own or the template's |
| `ended` | boolean | The series is not paused and yet has no next occurrence. Known only on the template, not on its copies. | Derived: `template` is set, `startDate` is absent, `paused` is not set |
| `summary` | string | The rule in words, such as "every 2 weeks on Mon, Fri". | Derived from the rule (RFC 017) |

RFC 017 specifies how the rule is stored and how the summary is worded. A todo or project carries `repeat` when it belongs to a series: the template itself and every copy Things created from it. A rule that cannot be decoded leaves the item with `repeating` set and no `repeat`; it never fails the read. A rule whose unit is none of the four has the summary `repeats`. Where the rule is shown as one string, it is the summary followed by `(paused)` or `(ended)` when either holds, paused first.

#### 2.9 Item

`Item` is one row of a list that mixes todos and projects, as the app's own lists do: a project scheduled for today sits in Today among the todos. It holds exactly one of a `Todo` or a `Project`. It is a pairing at the list level only (RFC 016); there is still no union model.

| Property | Type | Meaning | Source |
| --- | --- | --- | --- |
| `type` | `todo` or `project` | Which of the two the item holds. | Which one is set |
| `todo` | `Todo`, optional | The todo, when the item is one. | Section 2.2 |
| `project` | `Project`, optional | The project, when the item is one. | Section 2.3 |
| `uuid`, `title`, `status`, `tags`, `areaUUID`, `startDate`, `deadline`, `createdAt`, `modifiedAt` | as on the object held | What the two types share, readable without asking which one it is. | The object held |
| `stoppedAt` | `Timestamp`, optional | When the item was completed or canceled. Absent while it is open. | `completedAt`, else `canceledAt` |
| `upcomingDate` | `CalendarDay`, optional | The day Upcoming files the item under. | `startDate`, else `deadline` |

Serialized, an item is the todo or project object led by a `type` property, so every mixed list has one item shape.

#### 2.10 Serialized forms

This RFC does not set a serialized form. Two consumers define their own. The tools convert the model into the item shape of RFC 014. The CLI's `json` and `yaml` output writes the model directly, and RFC 012 ("JSON and YAML objects") is its contract: snake_case keys (`areaUUID` as `area_uuid`, `startDate` as `start_date`, `createdAt` as `created_at`, `afterCompletion` as `after_completion`), enumerations as the strings of section 2.1, and optional properties without a value and booleans that are false left out.

### 3. Time fields

| Property | Type | Meaning | Stored as |
| --- | --- | --- | --- |
| `startDate` | `CalendarDay` | Scheduled day | Packed day |
| `deadline` | `CalendarDay` | Due day | Packed day |
| `reminder` | `TimeOfDay` | Reminder time | Packed time |
| `createdAt` | `Timestamp` | Creation | Fractional Unix seconds |
| `modifiedAt` | `Timestamp` | Last modification | Fractional Unix seconds |
| `completedAt` | `Timestamp` | Completion | `stopDate`, fractional Unix seconds, while the status is `completed` |
| `canceledAt` | `Timestamp` | Cancellation | `stopDate`, fractional Unix seconds, while the status is `canceled` |
| `repeat.until` | `CalendarDay` | Last day of a series | Unix seconds at midnight UTC of that day, inside the rule |

- **One stop column.** The database has a single `stopDate`. It is reported as `completedAt` or `canceledAt` according to the status, and as neither for an open item, whatever the column holds. A stored zero is no value.
- **Packed day.** A day is stored as `year<<16 | month<<12 | day<<7`. The year takes every bit above the month field; it is not 11 bits wide (RFC 015).
- **Sentinels.** A packed day outside `[0002-01-01, 4001-01-01)` is not a date and decodes to no value. Things writes 0001-01-01 for "unset" (older databases store it, instead of NULL, on a template with no next occurrence) and 4001-01-01 for "decided per occurrence" (the deadline of a repeating template that has one).
- **Packed time.** A time of day is stored as `hour<<26 | minute<<20`. Zero is a real reminder at 00:00. Only NULL, or a negative value, means no reminder.
- **Timestamps.** Fractional Unix seconds, decoded at microsecond precision. Confirming a write depends on it to tell two writes within the same second apart (RFC 015, RFC 022 section 3).
- **No zone in a day.** `CalendarDay` and `TimeOfDay` carry no zone. The `Clock` (RFC 018 section 4) supplies the current calendar day in the account's time zone, and that is the only "today" the read model knows (RFC 020 section 3).
- **One decoder.** A query selects the stored integers and reals unchanged. They are decoded in one place, the codecs of `core/replica` (RFC 018 section 5), never in SQL and never by hand anywhere else.

### 4. Relationships

Every relationship follows the same pattern: the parent is inline on the child, and the children are a query.

| Relationship | Direction | How it is read |
| --- | --- | --- |
| Todo to project | upward | `projectUUID`, `projectTitle` on the todo |
| Todo to area | upward | `areaUUID`, `areaTitle` on the todo |
| Todo to heading | upward | `headingUUID`, `headingTitle` on the todo |
| Project to area | upward | `areaUUID`, `areaTitle` on the project |
| Heading to project | upward | `projectUUID`, `projectTitle` on the heading |
| Project to todos | downward | Todo query with `projectUUID`; includes the todos under the project's headings |
| Project to headings | downward | Heading query with `projectUUID` |
| Area to todos | downward | Todo query with `areaUUID`; includes the todos in the area's projects |
| Area to projects | downward | Project query with `areaUUID` |
| Heading to todos | downward | Todo query with `headingUUID` |
| Tag to todos, tag to projects | association | Todo or project query with `tagTitle` |
| Tag to areas | association | Area query with `tagTitle` |
| Tag to child tags | downward | Tag query with `parentUUID` |

Upward references come from the joins of the query that produced the row, at no extra cost. A downward or association read is one more query against the same `SqlDatabase`.

### 5. What a query can filter

`TaskFilter` is the single description of a task query. It serves todos, projects, and headings alike; `types` says which. Every field is optional, an unset field constrains nothing, and the fields that are set combine with AND. The few rules that need an OR are single fields with a fixed predicate (the view group).

| Field | Group | Selects |
| --- | --- | --- |
| `uuid` | identity | The item with exactly this identifier. |
| `uuidPrefix` | identity | Items whose identifier starts with this text. |
| `title` | identity | Items whose title contains this text. |
| `types` | state | Items of any of the listed task types. An empty list means any type. |
| `status` | state | Items with exactly this status. Unset means any status. |
| `closed` | state | Completed and canceled items. Ignored when `status` is set. |
| `start` | state | Items in exactly this start bucket. |
| `areaUUID` | relationship | Items whose effective area is this one: directly in the area, or in one of its projects. |
| `hasArea` | existence | Items that have (true) or lack (false) an effective area. |
| `projectUUID` | relationship | Items whose effective project is this one: directly in the project, or under one of its headings. For a heading, the project it belongs to. |
| `hasProject` | existence | Items that have (true) or lack (false) an effective project. |
| `headingUUID` | relationship | Todos filed under this heading. |
| `hasHeading` | existence | Todos that are (true) or are not (false) under a heading. |
| `tagTitle` | relationship | Items carrying a tag with exactly this title. |
| `hasTags` | existence | Items that carry at least one tag (true) or none (false). |
| `trash` | scope | `excluded`, the default: items that are not trashed and not inside a trashed project. `only`: items that are themselves trashed. `any`: no constraint. |
| `templates` | scope | `excluded`, the default: no repeating templates. `only`: repeating templates only. `any`: both. |
| `startDateFilter` | date | A date condition on the effective start date, which for a template is its next occurrence. |
| `stopDateFilter` | date | A date condition on the calendar day on which the item was completed or canceled. |
| `deadlineFilter` | date | A date condition on the deadline. |
| `createdAfter` | date | Items created strictly after this instant. |
| `searchQuery` | search | Items whose own title or notes contain this text. |
| `inToday` | view | Items the app lists in Today (section 6). |
| `inUpcoming` | view | Items the app files under a future day in Upcoming (section 6). |
| `containerNotSomeday` | view | Drops items whose project is in Someday. |
| `containerOpen` | view | Drops items whose project is completed or canceled. |
| `containerNotTrashed` | view | Drops items whose project is trashed. |
| `order` | order | One of the six orders below. `sidebar` when unset. |
| `limit` | size | At most this many rows. Unset or not positive means no limit. There is no offset. |

Rules that hold across the table:

- **A value beats its existence twin.** When `areaUUID` and `hasArea` are both set, the value is used and the existence field is ignored. The same holds for project, heading, and tag.
- **Text matches literally.** In `uuidPrefix`, `title`, and `searchQuery` the characters `%`, `_`, and backslash have no special meaning. Matching ignores case for ASCII letters only, the behavior of SQLite's `LIKE`. `uuid` and `tagTitle` are exact, case-sensitive comparisons.
- **`title` is a substring.** There is no exact-title field. Target resolution takes its exact-title tier from the substring matches (RFC 020 section 1).
- **Search reads the item's own text.** It does not match the title of the item's area (RFC 015).
- **A tag reference to a deleted tag is not a tag.** It satisfies neither `tagTitle` nor `hasTags`.
- **Scopes are opt-out.** Including trashed items is `trash` any, and including templates is `templates` any (RFC 015 section 4). A lookup by identifier sets both, so that every identifier a view prints can be resolved (RFC 015 section 5).
- **Inside a trashed project** means directly in it or under one of its headings. The default trash scope hides such todos although they are not trashed themselves.
- **The container fields read the effective project.** An item outside any project counts as sitting in one that is active, open, and not trashed, so the three fields keep it.
- **`createdAfter` compares instants.** No time zone is involved, and the bound keeps its microseconds.

#### Date conditions

A date condition is exactly one of these forms:

| Form | Keeps |
| --- | --- |
| Exists, true or false | Rows where the stored value is present, or absent. |
| `future` | Rows dated after today. |
| `past` | Rows dated today or earlier. |
| Comparison with a given day: on, before, on or before, after, on or after | Rows whose day compares so with the given one. |

- **Today is the `Clock`'s.** The current calendar day is rendered into the query by the read model and never asked of SQLite, so a pinned clock governs every relative filter and view (RFC 015).
- **`past` includes today.** `future` does not.
- **A row with no value** satisfies only "exists false".
- **Existence tests the stored value.** For the start date that value is the effective start date, in which a sentinel next occurrence already counts as absent. For the deadline it is the column itself, so the 4001-01-01 sentinel counts as present. It occurs only on repeating templates, which the default scope excludes.
- **The stop date is compared as a day.** The stored instant is first turned into the calendar day on which it falls in the `Clock`'s time zone.
- **A comparison day is clamped** to the range 0001-01-02 through 9999-12-31 before it is rendered, so a bound beyond either end still compares where it would otherwise match nothing.

#### Orders

| Order | Sort keys, in sequence |
| --- | --- |
| `sidebar` | The area's position, the effective project's position, the heading's position, the item's own position, then most recently modified first. |
| `today` | The Today position (`todayIndex`), then the item that entered Today most recently first (`todayIndexReferenceDate`, descending), then the item's own position. |
| `upcoming` | The day the item is filed under (effective start date, else deadline), then the Today position, then the item's own position. |
| `deadline` | The deadline, soonest first, then the item's own position. |
| `stopDateDesc` | The stop instant, most recent first, then the item's own position. |
| `modifiedDesc` | The modification instant, most recent first, then the item's own position. |

A missing key sorts first in an ascending key, which is where the app lists whatever has no area, project, or heading. Positions are the `index` columns of the tables; they order results and are not properties of the model. Every order ends in the item's own position so that equal keys never fall back to storage order (RFC 016). New items all start at position 0, which is why the sidebar order has one more tiebreak on modification.

#### Area and tag queries

| Query | Field | Selects |
| --- | --- | --- |
| Area | `uuid` | The area with exactly this identifier. |
| Area | `title` | The area with exactly this title, case-sensitive. |
| Area | `visible` | Visible areas (true) or hidden ones (false). An area whose `visible` column is NULL was never hidden and counts as visible. |
| Area | `tagTitle` | Areas carrying a tag with exactly this title. |
| Area | `hasTag` | Areas with at least one tag (true) or none (false). |
| Tag | `uuid` | The tag with exactly this identifier. |
| Tag | `title` | The tag with exactly this title, case-sensitive. |
| Tag | `parentUUID` | The child tags of this tag. |

Areas and tags come back in their own position order. `title` is a substring on a task and an exact match on an area or a tag. As with tasks, `tagTitle` takes precedence over `hasTag`. No tool sets `visible`, and its column is among those RFC 019 section 3 lists without a known wire counterpart.

#### Results

A task query or an area query is run for its rows or for a count. The count applies the same filter and ignores `limit`. A single-item read is the same query limited to one row. An empty result is an empty list, never a null.

Paging is not a query feature. The tools and the CLI fetch a list, then filter, sort, and page it themselves (RFC 013, RFC 014), which is how their envelope can report a total.

### 6. Views

RFC 016 is the contract for what each view lists and in what order; its rules were derived by comparing with the app. This section records how each view is expressed with the fields of section 5, because that expression is what gets ported. A view is a filter plus an order, run with the `Clock`, and returns a list of `Item`. Upcoming and Someday are two such queries, the second appended to the first. Scopes are at their defaults unless a row says otherwise.

| View | Types | Filter | Order |
| --- | --- | --- | --- |
| Inbox | todo | `status` incomplete, `start` inbox | `sidebar` |
| Today | todo, project | `status` incomplete, `inToday` | `today`; then the todos with `evening` are moved after everything else, keeping their relative order |
| Upcoming, first part | todo, project | `status` incomplete, `templates` any, `inUpcoming` | `upcoming` |
| Upcoming, second part | todo, project | `status` incomplete, `templates` only, `startDateFilter` exists false | `today` |
| Anytime | todo | `status` incomplete, `start` anytime, `containerNotSomeday` | `sidebar` |
| Someday, first part | todo | `status` incomplete, `start` someday, `startDateFilter` exists false, `hasProject` false | `sidebar` |
| Someday, second part | project | `status` incomplete, `start` someday, `startDateFilter` exists false | `sidebar` |
| Logbook | todo, project | `closed`, `containerOpen`, `stopDateFilter` exists true | `stopDateDesc` |
| Deadlines | todo, project | `status` incomplete, `deadlineFilter` exists true | `deadline` |
| Trash | todo, project | `trash` only, `containerNotTrashed` | `modifiedDesc` |

The two view predicates, exactly:

- **`inToday`** keeps an item when any of these holds: its start bucket is `anytime` and it has a stored start date; its start bucket is `someday` and its stored start date is today or earlier (the app moves such items into Today the next time it runs); or it has no stored start date, its deadline is today or earlier, and the deadline was not dismissed from Today (`deadlineSuppressionDate` is NULL).
- **`inUpcoming`** keeps an item when its effective start date is after today, or when it has no effective start date, is not a repeating template, and its deadline is after today.

The Logbook is the only view with a parameter, the instant to list from, because it is the only one that grows without bound. Given one, its stop-date condition becomes "after the day of that instant": the comparison is by day, so items closed on a later calendar day are kept.

### 7. What is loaded with a row

- **Parent references.** Always, from the joins of the query.
- **Tags.** Every task row and area row carries a has-tags flag computed in the same query. Titles are fetched only for rows where it is set, in the tags' own order, and a reference to a tag that no longer exists is skipped. Tags are therefore present on every list.
- **Checklist.** Not loaded by a list query. Loaded by a single-item read of a todo. A list query can opt in, and then only the todos whose has-checklist flag is set cost a lookup.
- **Repeat rule.** It comes with the row: a generated copy reads its template's rule and paused state through `rt1_repeatingTemplate` in the same query.
- **Children.** Never. A caller that wants a project's todos and headings reads them with the relationship filters of section 4.

The has-tags and has-checklist flags and the tag filters are correlated existence tests, not joins (RFC 015). A join against the tag table produced two rows for one task when a dangling tag reference sat next to a real one. With an existence test every task is produced once.

### 8. What is not ported

The Go library exposed this layer through typed, chainable query builders, one per domain type, reached from a single `Client` entry point that also carried the URL-scheme write builders. Neither is ported in the first version of the rewrite.

- **They were a public API, and the first version has none.** RFC 018 section 1 lists a TypeScript library API as out of scope for the first version: whether the rewrite exposes one is decided after the tools work. RFC 018 section 5 marks the query builders "not ported for now" for that reason.
- **The layer beneath them is what the tools need.** RFC 020 section 1 ports the domain model, `TaskFilter`, the SQL generation, the effective-container expressions, the conversion from rows, and the views. The tools and target resolution are written against that layer directly.
- **The `Client` bundled what the rewrite keeps apart.** It held a database handle, a clock, and the URL-scheme token. In the rewrite a backend hands the core a `SqlDatabase` and a `Clock` (RFC 018 section 4), and the token belongs to the local backend alone (RFC 022 section 2).

Nothing a builder could express is lost: every builder filter is a field of section 5. What the builders added was a chaining syntax, a per-type choice of which filters were offered (a heading query could only be narrowed by identifier and project), and the guarantee that a partly built query could be reused without being changed by later calls. Those belonged to the public API and go with it; the filter itself has no per-type guard. The builders also named each filter by its kind: `With` for identity, `In` for a relationship, `Has` for existence. The Group column of section 5 keeps the three kinds, and the existence fields keep the `has` prefix.

## Implementation Notes

- **Where it lives.** `core/readmodel` holds the filter, the SQL generation, the conversion from rows, and the views. `core/replica` holds the codecs for packed days, packed times, timestamps, and repeat rules. `core/resolve` and `core/tools` are its consumers. The read model is handed a `SqlDatabase` and a `Clock` and knows nothing else about its backend (RFC 018 section 4, RFC 020 section 1).
- **One expression, two uses.** The effective project, the effective area, and the effective start date are each one SQL expression used both in the select list and in the conditions, so a filter always tests exactly the value a row reports.
- **Joins.** A task row is outer-joined to its project, its heading, the heading's project, the area named by the effective-area expression, and its series template.
- **Text conditions.** The Go implementation matched text with `LIKE` and an escape clause, and wrote escaped values into the statement. RFC 020 section 2 replaces `LIKE` with `instr()` and `substr()` comparisons under `lower()`, because of the pattern-length limit of Durable Object SQLite, and requires every value to be bound. The observable behavior stays the one section 5 describes.
- **The stop-date day.** `stopDateFilter` is the one place where SQL turns a stored instant into a calendar day. The Go implementation used SQLite's `localtime` modifier for it, which reads the zone of the process. A runtime without a local zone cannot rely on that and has to derive the day from the `Clock`'s zone. RFC 020 section 3 states the zone rule for "today"; the same zone applies here, and the Logbook's day window is where a user would see the difference.
- **Tag and checklist lookups.** The Go implementation issued one lookup per row that has tags, and one per todo whose checklist is loaded. RFC 020 section 2 covers batching such lookups within the bound-parameter limit.
- **Day and time in output.** The two consumers render the same value types differently. The CLI writes a `CalendarDay` as an RFC 3339 instant at midnight in the clock's zone and a `TimeOfDay` as an instant on the zero date (RFC 012, "JSON and YAML objects"). The tools write `YYYY-MM-DD` and `HH:MM` (RFC 014). Neither rendering is the model's representation.
- **Parity.** Conformance to this specification is tested, not argued: the Go implementation generates golden outputs over the shared fixture database with a pinned clock, and the port must reproduce them (RFC 020 section 5).

Amendments folded into this revision. Where the earlier text of this RFC and the implementation disagreed, the implementation was followed:

- A todo's project and area are the effective ones, and `areaUUID`, `hasArea`, `projectUUID`, and `hasProject` filter on them. The earlier text copied the row's columns (RFC 015 section 1).
- Search no longer matches the area's title (RFC 015 section 1).
- The year of a packed day is open-ended, sentinel days decode to no value, and decoding left SQL (RFC 015 section 2).
- Timestamps keep microseconds, and `modifiedAt` falls back to the creation instant. The earlier text converted whole seconds (RFC 015 section 2).
- Relative date conditions take today from the clock, not from SQLite (RFC 015 section 3).
- The trash scope has three states and its default also hides what is inside a trashed project. It replaces a trashed flag plus a separate "context trashed" flag. The template scope is new (RFC 015 section 4).
- `template` is a property, and a template's `startDate` is its next occurrence (RFC 013, RFC 015 section 4).
- `evening` and `repeating` are properties (RFC 012). `repeat` is a property (RFC 017).
- `uuidPrefix`, `title`, and `limit` are filters. The earlier text listed prefix matching as removed and did not mention the other two, although the implementation had all three for todos from the start. Prefix matching on projects and headings, and literal matching of the text, came with target resolution (RFC 012).
- The eight views exist again, as filters plus orders returning `Item`. The earlier text removed the convenience view methods. With them came `closed`, `inToday`, `inUpcoming`, the three container fields, and the six named orders in place of a single "order by Today position" switch; the sidebar order became the default (RFC 016).
- The has-tags and has-checklist flags are existence tests. The earlier text took them from joins (RFC 015).

Decisions kept from the earlier design:

- No union task type and no generic "tasks" query. A mixed list uses `Item`, at the list level only.
- No nested children on any type, and no flag to include them.
- No type property on `Area`, `Tag`, or `ChecklistItem`. Only `Item` has one.
- Position columns order results and stay out of the model.
- No filter for a dismissed deadline. `deadlineSuppressionDate` is read only inside the Today rule (RFC 012).
