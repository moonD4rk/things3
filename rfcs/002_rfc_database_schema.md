# RFC 002: Database Schema

Status: Reference Author: @moond4rk Revised: 2026-12-16 (TypeScript rewrite, RFC 018)

## Summary

This document describes the Things 3 SQLite database schema that the read model of RFC 020 runs against. It provides complete table definitions, column types, and the relationships between tables that the read model depends on. In the TypeScript rewrite (RFC 018) the same schema describes two databases: the Things app's own database, read by the local backend (RFC 022), and the cloud replica (RFC 019).

## Two Databases, One Schema

The read model (`core/readmodel`) is handed a `SqlDatabase` (RFC 018) and runs the same SQL against either database.

|  | The app's database | The cloud replica |
| --- | --- | --- |
| Backend | Local (RFC 022) | Cloud (RFC 019) |
| Kept current by | The Things app. The local backend opens the file read-only and never writes to it. | The sync, which folds the account's Things Cloud history into rows |
| Tables | Every table in this document | `TMTask`, `TMChecklistItem`, `TMArea`, `TMTag`, `TMTaskTag`, `TMAreaTag` |
| `rt1_recurrenceRule` holds | An XML property list | The same rule as JSON text |

- **Same names.** The replica uses the table and column names of the app's database, so nothing below needs a second variant for it. Each replica table holds the columns the read model reads, plus the ones cloud writes need to build and verify a commit (RFC 019 section 3).
- **Tables that are not replicated.** `TMSettings` is not replicated: the read model reads only the URL-scheme token from it. `Meta` is not among the replica's six tables either.
- **Tables the replica adds.** `sync_state` and `raw_pages` belong to the sync, not to the Things schema. RFC 019 section 3 specifies them.
- **Same encodings, with one exception.** The replica stores a calendar day in the packed integer form described under Date Formats and a timestamp as fractional Unix seconds, so the SQL is unchanged. The codecs of `core/replica` do the conversion from the wire (RFC 019 section 4). The exception is `rt1_recurrenceRule`. The app stores the rule as an XML property list. Things Cloud sends it as a JSON object with the same two-letter keys (RFC 017), and the replica stores that JSON as text. The rule decoder takes a parsed object and is indifferent to the encoding: a property-list reader feeds it on the local backend, JSON on the cloud backend (RFC 020, RFC 022).
- **Columns still open.** Which replica columns can be filled from the wire is settled by the feasibility spike of RFC 019. Three columns have no known wire counterpart yet: `TMTask.rt1_nextInstanceStartDate`, `TMArea.visible`, and the newer recurrence form mirrored by `TMTask.repeater`.

The test fixture (`testdata/main.sqlite`, RFC 007) is a real Things database, so it has the shape of the app's database, with repeat rules stored as property lists.

## Database Location

Default paths (in order of precedence):

1. `$THINGSDB` environment variable
2. `~/Library/Group Containers/JLMPQHK86H.com.culturedcode.ThingsMac/ThingsData-*/Things Database.thingsdatabase/main.sqlite` (v3.15.16+)
3. `~/Library/Group Containers/JLMPQHK86H.com.culturedcode.ThingsMac/Things Database.thingsdatabase/main.sqlite` (older versions)

These paths locate the app's database for the local backend, where an explicit path takes precedence over all three (RFC 022). The replica is not found this way: it lives in the cloud backend's `SqlDatabase`, which is Durable Object storage on Cloudflare and a SQLite file on Node (RFC 018).

## Core Tables

### TMTask

Primary table for tasks, projects, and headings.

| Column | Type | Description |
| --- | --- | --- |
| uuid | TEXT | Primary key |
| leavesTombstone | INTEGER | Tombstone flag for sync |
| creationDate | REAL | Unix timestamp (UTC) |
| userModificationDate | REAL | Unix timestamp (UTC) |
| type | INTEGER | 0=to-do, 1=project, 2=heading |
| status | INTEGER | 0=incomplete, 2=canceled, 3=completed |
| stopDate | REAL | Unix timestamp when completed/canceled |
| trashed | INTEGER | 0=not trashed, 1=trashed |
| title | TEXT | Task title |
| notes | TEXT | Task notes/description |
| notesSync | INTEGER | Notes sync flag |
| cachedTags | BLOB | Cached tag data |
| start | INTEGER | 0=Inbox, 1=Anytime, 2=Someday |
| startDate | INTEGER | Things date format (see Date Formats) |
| startBucket | INTEGER | Start bucket |
| reminderTime | INTEGER | Things time format (see Date Formats) |
| lastReminderInteractionDate | REAL | Unix timestamp |
| deadline | INTEGER | Things date format |
| deadlineSuppressionDate | INTEGER | Things date format |
| t2_deadlineOffset | INTEGER | Deadline offset |
| index | INTEGER | Sort order in default view |
| todayIndex | INTEGER | Sort order in Today view |
| todayIndexReferenceDate | INTEGER | Reference date for Today index |
| area | TEXT | Foreign key to TMArea.uuid |
| project | TEXT | Foreign key to TMTask.uuid (parent project) |
| heading | TEXT | Foreign key to TMTask.uuid (parent heading) |
| contact | TEXT | Foreign key to TMContact.uuid |
| untrashedLeafActionsCount | INTEGER | Count of untrashed subtasks |
| openUntrashedLeafActionsCount | INTEGER | Count of open untrashed subtasks |
| checklistItemsCount | INTEGER | Total checklist items |
| openChecklistItemsCount | INTEGER | Open checklist items |
| rt1_repeatingTemplate | TEXT | Repeating template reference |
| rt1_recurrenceRule | BLOB | Recurrence rule data |
| rt1_instanceCreationStartDate | INTEGER | Things date format |
| rt1_instanceCreationPaused | INTEGER | Pause flag |
| rt1_instanceCreationCount | INTEGER | Instance count |
| rt1_afterCompletionReferenceDate | INTEGER | Things date format |
| rt1_nextInstanceStartDate | INTEGER | Things date format |
| experimental | BLOB | Experimental features data |
| repeater | BLOB | New repeater data |
| repeaterMigrationDate | REAL | Unix timestamp |

**Indexes**: stopDate, project, heading, area, rt1_repeatingTemplate

### TMArea

Areas for organizing tasks and projects.

| Column       | Type    | Description                |
| ------------ | ------- | -------------------------- |
| uuid         | TEXT    | Primary key                |
| title        | TEXT    | Area name                  |
| visible      | INTEGER | Visibility flag            |
| index        | INTEGER | Sort order                 |
| cachedTags   | BLOB    | Cached tag data            |
| experimental | BLOB    | Experimental features data |

### TMTag

Tags for categorizing tasks and areas.

| Column       | Type    | Description                       |
| ------------ | ------- | --------------------------------- |
| uuid         | TEXT    | Primary key                       |
| title        | TEXT    | Tag name                          |
| shortcut     | TEXT    | Keyboard shortcut                 |
| usedDate     | REAL    | Last used timestamp               |
| parent       | TEXT    | Parent tag UUID (for nested tags) |
| index        | INTEGER | Sort order                        |
| experimental | BLOB    | Experimental features data        |

### TMChecklistItem

Checklist items within tasks.

| Column               | Type    | Description                           |
| -------------------- | ------- | ------------------------------------- |
| uuid                 | TEXT    | Primary key                           |
| userModificationDate | REAL    | Unix timestamp                        |
| creationDate         | REAL    | Unix timestamp                        |
| title                | TEXT    | Item text                             |
| status               | INTEGER | 0=incomplete, 2=canceled, 3=completed |
| stopDate             | REAL    | Unix timestamp when completed         |
| index                | INTEGER | Sort order within task                |
| task                 | TEXT    | Foreign key to TMTask.uuid            |
| leavesTombstone      | INTEGER | Tombstone flag                        |
| experimental         | BLOB    | Experimental features data            |

**Indexes**: task

## Junction Tables

### TMTaskTag

Many-to-many relationship between tasks and tags.

| Column | Type | Description                |
| ------ | ---- | -------------------------- |
| tasks  | TEXT | Foreign key to TMTask.uuid |
| tags   | TEXT | Foreign key to TMTag.uuid  |

**Indexes**: tasks

### TMAreaTag

Many-to-many relationship between areas and tags.

| Column | Type | Description                |
| ------ | ---- | -------------------------- |
| areas  | TEXT | Foreign key to TMArea.uuid |
| tags   | TEXT | Foreign key to TMTag.uuid  |

**Indexes**: areas

## Metadata Tables

### TMSettings

Application settings.

| Column | Type | Description |
| --- | --- | --- |
| uuid | TEXT | Primary key (always 'RhAzEf6qDxCD5PmnZVtBZR') |
| logInterval | INTEGER | Log interval |
| manualLogDate | REAL | Manual log date |
| groupTodayByParent | INTEGER | Group Today by parent flag |
| uriSchemeAuthenticationToken | TEXT | Auth token for URL scheme |
| experimental | BLOB | Experimental features data |

### Meta

Database metadata.

| Column | Type | Description                           |
| ------ | ---- | ------------------------------------- |
| key    | TEXT | Primary key (e.g., 'databaseVersion') |
| value  | TEXT | Plist-encoded value                   |

## Date Formats

### Things Date (Integer)

Binary format: `YYYYYYYYYYYMMMMDDDDD0000000`

- Bits 16-26: Year (11 bits)
- Bits 12-15: Month (4 bits)
- Bits 7-11: Day (5 bits)
- Bits 0-6: Unused (7 bits)

**Masks**:

- Year: `0x7FF0000` (134152192)
- Month: `0xF000` (61440)
- Day: `0xF80` (3968)

**SQL Conversion to ISO Date**:

```sql
printf('%d-%02d-%02d',
    (startDate & 134152192) >> 16,
    (startDate & 61440) >> 12,
    (startDate & 3968) >> 7)
```

**Amended by RFC 015**: the year is not limited to 11 bits. It occupies every bit above the month field, and Things stores two sentinels that are not dates: 0001-01-01 for "unset" and 4001-01-01 for "decided per occurrence" (the deadline of a repeating template). The year mask above turns 4001 into 1953, so a value outside `[0002-01-01, 4001-01-01)` must be decoded as no date. RFC 015 therefore moved decoding out of SQL: a query selects the raw integer, and a single date codec interprets it. In the rewrite that codec belongs to `core/replica` (RFC 018). The SQL conversion above stays correct for ordinary dates, for example when inspecting a database by hand. The replica stores days in this packed form, sentinels included (RFC 019 section 4).

### Things Time (Integer)

Binary format: `hhhhhmmmmmm00000000000000000000`

- Bits 26-30: Hours (5 bits)
- Bits 20-25: Minutes (6 bits)
- Bits 0-19: Unused (20 bits)

**Masks**:

- Hours: `0x7C000000` (2080374784)
- Minutes: `0x3F00000` (66060288)

**SQL Conversion to HH:MM**:

```sql
printf('%02d:%02d',
    (reminderTime & 2080374784) >> 26,
    (reminderTime & 66060288) >> 20)
```

### Unix Timestamp (REAL)

Standard Unix timestamp stored as floating-point. Used for:

- `creationDate`
- `userModificationDate`
- `stopDate`

**SQL Conversion**:

```sql
datetime(creationDate, 'unixepoch', 'localtime')
```

## SQL Query Patterns

### Task Query (Base)

```sql
SELECT DISTINCT
    TASK.uuid,
    CASE
        WHEN TASK.type = 0 THEN 'to-do'
        WHEN TASK.type = 1 THEN 'project'
        WHEN TASK.type = 2 THEN 'heading'
    END AS type,
    CASE
        WHEN TASK.trashed = 1 THEN 1
    END AS trashed,
    TASK.title,
    CASE
        WHEN TASK.status = 0 THEN 'incomplete'
        WHEN TASK.status = 2 THEN 'canceled'
        WHEN TASK.status = 3 THEN 'completed'
    END AS status,
    CASE
        WHEN AREA.uuid IS NOT NULL THEN AREA.uuid
    END AS area,
    CASE
        WHEN AREA.uuid IS NOT NULL THEN AREA.title
    END AS area_title,
    CASE
        WHEN PROJECT.uuid IS NOT NULL THEN PROJECT.uuid
    END AS project,
    CASE
        WHEN PROJECT.uuid IS NOT NULL THEN PROJECT.title
    END AS project_title,
    CASE
        WHEN HEADING.uuid IS NOT NULL THEN HEADING.uuid
    END AS heading,
    CASE
        WHEN HEADING.uuid IS NOT NULL THEN HEADING.title
    END AS heading_title,
    TASK.notes,
    CASE
        WHEN TAG.uuid IS NOT NULL THEN 1
    END AS tags,
    CASE
        WHEN TASK.start = 0 THEN 'Inbox'
        WHEN TASK.start = 1 THEN 'Anytime'
        WHEN TASK.start = 2 THEN 'Someday'
    END AS start,
    CASE
        WHEN CHECKLIST_ITEM.uuid IS NOT NULL THEN 1
    END AS checklist,
    -- Things date conversion for start_date
    CASE WHEN TASK.startDate THEN
        printf('%d-%02d-%02d',
            (TASK.startDate & 134152192) >> 16,
            (TASK.startDate & 61440) >> 12,
            (TASK.startDate & 3968) >> 7)
    ELSE TASK.startDate END AS start_date,
    -- Things date conversion for deadline
    CASE WHEN TASK.deadline THEN
        printf('%d-%02d-%02d',
            (TASK.deadline & 134152192) >> 16,
            (TASK.deadline & 61440) >> 12,
            (TASK.deadline & 3968) >> 7)
    ELSE TASK.deadline END AS deadline,
    -- Things time conversion for reminder_time
    CASE WHEN TASK.reminderTime THEN
        printf('%02d:%02d',
            (TASK.reminderTime & 2080374784) >> 26,
            (TASK.reminderTime & 66060288) >> 20)
    ELSE TASK.reminderTime END AS reminder_time,
    datetime(TASK.stopDate, 'unixepoch', 'localtime') AS stop_date,
    datetime(TASK.creationDate, 'unixepoch', 'localtime') AS created,
    datetime(TASK.userModificationDate, 'unixepoch', 'localtime') AS modified,
    TASK.'index',
    TASK.todayIndex AS today_index
FROM
    TMTask AS TASK
LEFT OUTER JOIN
    TMTask PROJECT ON TASK.project = PROJECT.uuid
LEFT OUTER JOIN
    TMArea AREA ON TASK.area = AREA.uuid
LEFT OUTER JOIN
    TMTask HEADING ON TASK.heading = HEADING.uuid
LEFT OUTER JOIN
    TMTask PROJECT_OF_HEADING ON HEADING.project = PROJECT_OF_HEADING.uuid
LEFT OUTER JOIN
    TMTaskTag TAGS ON TASK.uuid = TAGS.tasks
LEFT OUTER JOIN
    TMTag TAG ON TAGS.tags = TAG.uuid
LEFT OUTER JOIN
    TMChecklistItem CHECKLIST_ITEM ON TASK.uuid = CHECKLIST_ITEM.task
WHERE
    {where_predicate}
ORDER BY
    {order_predicate}
```

### Common Filter Expressions

| Filter        | SQL Expression               |
| ------------- | ---------------------------- |
| Is to-do      | `type = 0`                   |
| Is project    | `type = 1`                   |
| Is heading    | `type = 2`                   |
| Is incomplete | `status = 0`                 |
| Is canceled   | `status = 2`                 |
| Is completed  | `status = 3`                 |
| Is in Inbox   | `start = 0`                  |
| Is Anytime    | `start = 1`                  |
| Is Someday    | `start = 2`                  |
| Is trashed    | `trashed = 1`                |
| Not trashed   | `trashed = 0`                |
| Not recurring | `rt1_recurrenceRule IS NULL` |

## Implementation Notes

### Schema Names and Integer Values

The read model (`core/readmodel`, RFC 018) depends on the table names and integer values below. They are properties of the schema, not of an implementation, so they are the same for the app's database and for the replica.

Table names:

| Table | Holds | In the replica |
| --- | --- | --- |
| `TMTask` | To-dos, projects, and headings | Yes |
| `TMArea` | Areas | Yes |
| `TMTag` | Tags | Yes |
| `TMChecklistItem` | Checklist items | Yes |
| `TMTaskTag` | Task-tag associations | Yes |
| `TMAreaTag` | Area-tag associations | Yes |
| `TMSettings` | Application settings, including the URL-scheme token | No |
| `Meta` | Database metadata | No |

Integer values and the filter expressions built from them:

| Column   | Value | Meaning    | Filter expression |
| -------- | ----- | ---------- | ----------------- |
| `type`   | 0     | To-do      | `type = 0`        |
| `type`   | 1     | Project    | `type = 1`        |
| `type`   | 2     | Heading    | `type = 2`        |
| `status` | 0     | Incomplete | `status = 0`      |
| `status` | 2     | Canceled   | `status = 2`      |
| `status` | 3     | Completed  | `status = 3`      |
| `start`  | 0     | Inbox      | `start = 0`       |
| `start`  | 1     | Anytime    | `start = 1`       |
| `start`  | 2     | Someday    | `start = 2`       |

### Python things.py Parity

The SQL patterns and constants in this document match the Python things.py implementation, which the project began as a port of:

| Feature | Python things.py | This document | Match |
| --- | --- | --- | --- |
| Task query structure | `make_tasks_sql_query()` | Task Query (Base) | Yes |
| Date conversion masks | `y_mask`, `m_mask`, `d_mask` | Year, month, and day masks | Yes |
| Time conversion masks | `h_mask`, `m_mask` | Hours and minutes masks | Yes |
| Filter expressions | String constants | Common Filter Expressions | Yes |
| Table names | `TABLE_*` constants | Table names above | Yes |
| JOIN structure | LEFT OUTER JOIN | LEFT OUTER JOIN | Yes |

This is the baseline the read model started from, not its current specification. RFC 015 and RFC 016 changed what a row reports and what a view contains (effective containers, dates selected as raw integers and decoded outside SQL, view membership derived against the app), and RFC 020 carries that behavior into the rewrite unchanged. Where those RFCs differ from the base query above, they are the specification.

## References

- Python source: https://github.com/thingsapi/things.py
- Test database: `testdata/main.sqlite` (inventory in RFC 007)
- RFC 015: packed-date and effective-container corrections
- RFC 017: recurrence rule keys
- RFC 018: the TypeScript rewrite, its two backends, and the `SqlDatabase` contract
- RFC 019: the cloud replica and its codecs
- RFC 020: the read model on both databases
- RFC 022: the local backend
