# RFC 004: URL Scheme

Status: Specification (implemented in Go through v0.6.0; TypeScript port tracked in RFC 018) Author: @moond4rk Revised: 2026-12-16 (TypeScript rewrite, RFC 018)

## Summary

On a Mac this project changes Things data in exactly one way: the app's `things:///` URL scheme. In the rewrite of RFC 018 that scheme is the write path of the local backend and of nothing else. The cloud backend writes history commits (RFC 021) and meets the scheme only when `open` hands back a `things:///show` link (RFC 022 section 4).

This RFC specifies the URL-scheme layer, `core/scheme`: the commands it builds, every parameter each command accepts and how its value is encoded, which commands need the authorization token, the structure of the `json` command, how a built URL is executed, and the limits of the scheme that no layer above works around. The builders are internal to the service. The Go implementation exposed them as a public library API; RFC 018 leaves a TypeScript library API out of the first version, so each builder is described here by the settings it accepts and the URL parameters they produce, not by a programming interface. Appendix A reproduces the official reference from Cultured Code.

## Design

### 1. Motivation, goals, and non-goals

A `things:///` URL is a flat list of string parameters, and Things answers a wrong one with silence: nothing is returned, and the write does not happen or happens differently. Four problems follow from that, and this layer exists to remove them.

1. **Free-form parameters.** A map of strings does not stop a misspelled key, a date in the wrong format, or a tag list that splits in the wrong place.
2. **Coverage.** Every command that creates, changes, or navigates has to be reachable, including `json`, which is the only path to some features (section 9).
3. **Closed value sets.** The `when` keywords and the built-in list IDs are fixed sets, not free text.
4. **The token.** Which commands need the authorization token is a property of the command. It is decided once, in this layer, not remembered by every caller.

Goals:

- One builder per command. A builder accepts a closed set of settings and owns their encoding and their validation, so no other module writes a URL parameter by hand.
- Complete coverage of the commands that create, change, or navigate.
- The token requirement is structural: an `update` URL cannot be produced without a token, and a creation never reads one (section 4).
- A setting that Things would silently misread is rejected before anything is sent (section 11).
- Building is pure. It starts no process and touches no platform API, and the same settings always give the same URL.

Non-goals:

- Handling x-callback-url responses. No return parameter of Appendix A.9 is read.
- Enforcing the rate limit. It is documented in section 12 and left to the caller.
- A public library API. The builders serve the tools and the CLI (RFC 018 section 1).
- Working around a limit of the scheme (section 13).

### 2. Module placement

Building a URL and running it are separate concerns, and only the second needs a Mac.

| Concern | Where | Notes |
| --- | --- | --- |
| Building, encoding, and validating URLs | `core/scheme` | No platform imports (RFC 018 section 4). The cloud backend uses the same builders to produce the link that `open` returns, and never executes it. |
| Executing a URL | `core/scheme`, through the injected `run` dependency | `run` starts a process. `runtime/node` supplies it from `child_process`. It does not exist on Cloudflare. |
| The authorization token | Read from the settings table of the Things database through `SqlDatabase` | Section 4. |
| What an edit or a schedule means | `core/change`, turned into builder settings by the local renderer | Section 14 and RFC 022 section 2. |
| Confirming that a write landed | `core/verify` | Polls the database (RFC 022 section 3). Not part of this layer. |

```
core/tools        add_todo, add_project, complete, schedule, move, edit, open
    |
    |   schedule, edit: core/change describes the change,
    |   the local renderer turns it into builder settings
    v
core/scheme       one builder per command  ->  things:///command?parameters
    |
    v
run               open or osascript, started by runtime/node
    |
    v
Things app        a write is confirmed afterwards by core/verify
```

### 3. Commands

A URL has the form `things:///command?parameter=value&parameter=value` (Appendix A.1).

| Command | Purpose | Token | Builder | Reached from |
| --- | --- | --- | --- | --- |
| `add` | Create one todo, or several from a list of titles | No | Yes | `add_todo` |
| `add-project` | Create a project, optionally with child todos | No | Yes | `add_project` |
| `update` | Modify an existing todo | Yes | Yes | `complete`, `schedule`, `move`, `edit` on a todo |
| `update-project` | Modify an existing project | Yes | Yes | The same tools on a project |
| `show` | Navigate to an item or a list | No | Yes | `open` with a target or a view |
| `search` | Open the app's search screen | No | Yes | `open` with a query |
| `json` | Create or update several items from a JSON array | Only for updates | Yes | No tool yet; kept complete for batch creation (RFC 017 section 4) |
| `version` | Report the scheme and app versions | No | No | Nothing. It answers only through x-callback-url, which is a non-goal. |

The builders, grouped by what they need and how their URLs are run:

```
core/scheme
  no token
    add               -> things:///add?...               run in the background
    add-project       -> things:///add-project?...       run in the background
    json (creations)  -> things:///json?data=...         run in the background
    show              -> things:///show?...              run in the foreground
    search            -> things:///search?...            run in the foreground
  token, read from the database
    update            -> things:///update?...            run in the background
    update-project    -> things:///update-project?...    run in the background
    json (any update) -> things:///json?auth-token=...   run in the background
```

Every builder can be asked for its URL without running it. That is what the CLI's `--dry-run` prints (RFC 012), what the cloud `open` returns, and what the tests record (section 17).

### 4. The token requirement

Things requires an authorization token for every command that modifies an existing item. The layer decides who needs one by which builder is in use, so a caller can neither forget the token nor supply one where none is wanted.

| Builder | Token |
| --- | --- |
| `add`, `add-project`, `show`, `search` | Never sent and never read. |
| `update`, `update-project` | Always sent as `auth-token`. The builder is created from the target's identifier and a token source and cannot exist without them. |
| `json` | Sent as `auth-token` only when at least one entry is an update. A batch of creations carries no token and does not read one, even when reading it would fail. |

Rules for the token itself:

- **Source.** The `uriSchemeAuthenticationToken` column of the settings table `TMSettings` in the Things database (RFC 002). It is read, never asked for (RFC 022 section 2).
- **Lazy.** The token is read when the first URL that needs it is built, not at startup.
- **Cached on success, retried on failure.** A token that was read is reused for the rest of the session. A failed read or an empty value is not cached, so the next write tries again: a user can enable Things URLs while the server keeps running.
- **Empty is an error.** A missing or empty token means Things URLs were never enabled. The update is not sent, and the error says where to enable them: Things, Settings, General, Enable Things URLs.

Because an update builder always has a token source, "the caller forgot the token" is not an error condition. The only token errors are that the source yields nothing or fails (section 11).

### 5. Scheduling values (`when`)

`when` is one URL parameter that carries three things: a day, a Things-specific bucket that is not a day, and optionally a reminder time. A builder accepts them as separate settings and folds them into the one value.

| Setting | `when` value | Notes |
| --- | --- | --- |
| A calendar date | `yyyy-mm-dd` | Zero-padded. Only the date is used; a time of day on the input is ignored. An unset date sets nothing. |
| This evening | `evening` | A Things concept that cannot be expressed as a date. |
| Anytime | `anytime` | No specific day. `update` accepts it although the official documentation lists it only for `add` (verified, RFC 017). |
| Someday | `someday` | Indefinite future. |
| Reminder (hour, minute) | The day followed by `@HH:MM` | Hour 0 to 23 and minute 0 to 59, each written with two digits. There is no reminder parameter: the scheme carries a reminder only inside `when`. |

How a reminder combines with the day:

| Day setting | Reminder | `when` value |
| --- | --- | --- |
| Date 2026-12-20 | 14:30 | `2026-12-20@14:30` |
| This evening | 18:30 | `evening@18:30` |
| None | 08:05 | `today@08:05` (a missing day defaults to `today`) |
| Someday or anytime | Any | Rejected: neither has a day to remind on |

The reminder is folded in when the URL is built, so the order in which the day and the reminder are set does not matter, and building twice appends the time once.

The tools and the CLI accept `when` as text and map it onto those settings. The match is exact and lower case.

| `when` argument | Setting | `when` in the URL |
| --- | --- | --- |
| `today` | Today's calendar date | The date, for example `2026-12-16`, not the keyword |
| `tomorrow` | Tomorrow's calendar date | The date, for example `2026-12-17` |
| `evening` | This evening | `evening` |
| `anytime` | Anytime | `anytime` |
| `someday` | Someday | `someday` |
| `YYYY-MM-DD` | That date | The same text |
| Anything else | None | Rejected as invalid input, naming the six accepted forms |

Things itself also accepts `today` and `tomorrow` as keywords, natural-language dates, and 12-hour times (Appendix A.4). The builders emit none of these, with one exception: `today` appears as the default day of a reminder.

### 6. List IDs

The `show` command addresses a built-in list by a fixed identifier. The set is closed.

| List ID           | List            |
| ----------------- | --------------- |
| `inbox`           | Inbox           |
| `today`           | Today           |
| `anytime`         | Anytime         |
| `upcoming`        | Upcoming        |
| `someday`         | Someday         |
| `logbook`         | Logbook         |
| `tomorrow`        | Tomorrow        |
| `deadlines`       | Deadlines       |
| `repeating`       | Repeating       |
| `all-projects`    | All Projects    |
| `logged-projects` | Logged Projects |

The `view` argument of `open` maps onto a subset: `inbox`, `today`, `upcoming`, `anytime`, `someday`, `logbook`, and `deadlines` go to the list ID of the same name, and `projects` goes to `all-projects`. The scheme has no list ID for the Trash, so the Trash is not a navigation target (RFC 014).

### 7. Encoding

These rules hold for every builder.

**The query string.**

- Keys and values are percent-encoded as UTF-8. Every byte is escaped as `%XX`, with upper-case hexadecimal digits, except ASCII letters, digits, and the four characters `-`, `_`, `.`, `~`. Appendix A.8 writes its examples in lower case (`%0a`); the case of the digits is not significant.
- A space is `%20`, never `+`: Things expects `%20`. A literal plus sign is `%2B`, so the two cannot be confused.
- So a comma is `%2C`, a newline `%0A`, `@` is `%40`, `:` is `%3A`, `&` is `%26`, `=` is `%3D`, `#` is `%23`, and `%` is `%25`. A character outside ASCII becomes one escape per UTF-8 byte: U+00E9 is `%C3%A9`.
- A parameter appears at most once. A setting made twice keeps the last value.
- A setting that was never made produces no parameter. A setting made with an empty value produces the parameter with an empty value (`deadline=`), which is how `update` clears a field (Appendix A.2.3).
- The order of parameters carries no meaning.

**Values by type.** The `json` column is the form the same setting takes as an attribute inside the `json` command (section 9).

| Type | In the query | In `json` | Rules |
| --- | --- | --- | --- |
| Text | The text | String | `title` at most 4,000 characters and `notes` at most 10,000, counted in Unicode code points, not bytes. Other text settings are not length-checked by the builder. |
| Boolean | `true` or `false` | `true` or `false` | An explicit false is sent as `false`, not dropped. Reopening an item depends on it. |
| Tag list | Joined with `,` | Array of strings | A tag that contains a comma is rejected, in both forms. In the query an empty list gives an empty value. |
| Line list (checklist items, `titles`, `to-dos`) | Joined with a newline (U+000A) | Checklist: array of item objects | In the query an entry that contains a newline is rejected, because it would silently become two entries, and an empty list gives an empty value. |
| Calendar date | `yyyy-mm-dd` | The same string | Four-digit year, two-digit month and day. Taken from the calendar fields of the given date, with no time-zone conversion. |
| Timestamp | RFC 3339 with second precision and the UTC offset of the given instant, `Z` for UTC | The same string | For example `2026-06-15T10:30:00Z` or `2026-06-15T10:30:00+08:00`. Fractions of a second are dropped. |
| Reminder | Folded into `when` | Folded into the `when` string | Section 5. |

A builder holding an invalid setting produces no URL at all (section 11).

### 8. Builders

Each table lists every setting the builder accepts, the URL parameter it produces, and the value format by the type names of section 7. "By title" and "by identifier" are alternatives for the same destination; the tools always send the identifier, because `core/resolve` has already turned the caller's text into one.

#### `add`

Creates a todo. No token.

| Setting | URL parameter | Value format | Notes |
| --- | --- | --- | --- |
| Title | `title` | Text, at most 4,000 characters |  |
| Titles | `titles` | Line list | Creates one todo per line. Each title is at most 4,000 characters. |
| Notes | `notes` | Text, at most 10,000 characters |  |
| When: a date | `when` | Calendar date | Section 5. |
| When: this evening, anytime, someday | `when` | `evening`, `anytime`, `someday` | Section 5. |
| Reminder | `when` | `@HH:MM` after the day | Section 5. |
| Deadline | `deadline` | Calendar date | An unset date sets nothing. |
| Tags | `tags` | Tag list | Tags must exist already. Things ignores an unknown tag without an error. |
| Checklist items | `checklist-items` | Line list | At most 100 items. |
| List, by title | `list` | Text | The project or area to add to. |
| List, by identifier | `list-id` | Text | The project or area to add to. Things lets it override `list`. |
| Heading, by title | `heading` | Text | A heading inside the target project. |
| Heading, by identifier | `heading-id` | Text | Things lets it override `heading`. |
| Completed | `completed` | Boolean |  |
| Canceled | `canceled` | Boolean | Things lets it override `completed`. |
| Show quick entry | `show-quick-entry` | Boolean | Shows the quick entry dialog instead of adding the todo. |
| Reveal | `reveal` | Boolean | Navigates to the new todo. |
| Creation date | `creation-date` | Timestamp | Things ignores a date in the future. |
| Completion date | `completion-date` | Timestamp | Things ignores a date in the future. |

#### `add-project`

Creates a project. No token.

| Setting | URL parameter | Value format | Notes |
| --- | --- | --- | --- |
| Title | `title` | Text, at most 4,000 characters |  |
| Notes | `notes` | Text, at most 10,000 characters |  |
| When: a date | `when` | Calendar date | Section 5. |
| When: this evening, anytime, someday | `when` | `evening`, `anytime`, `someday` | Section 5. |
| Reminder | `when` | `@HH:MM` after the day | Section 5. |
| Deadline | `deadline` | Calendar date | An unset date sets nothing. |
| Tags | `tags` | Tag list | As for `add`. |
| Area, by title | `area` | Text | The parent area. |
| Area, by identifier | `area-id` | Text | Things lets it override `area`. |
| Todos | `to-dos` | Line list | One child todo per line, by title. |
| Completed | `completed` | Boolean |  |
| Canceled | `canceled` | Boolean |  |
| Reveal | `reveal` | Boolean | Navigates to the new project. |
| Creation date | `creation-date` | Timestamp |  |
| Completion date | `completion-date` | Timestamp |  |

#### `update`

Modifies an existing todo. The first two rows are not optional.

| Setting | URL parameter | Value format | Notes |
| --- | --- | --- | --- |
| Target | `id` | Text | Required. The todo's identifier. An empty one is an error. |
| Token | `auth-token` | Text | Required. Supplied by the layer (section 4). |
| Title | `title` | Text, at most 4,000 characters | Replaces the title. |
| Notes | `notes` | Text, at most 10,000 characters | Replaces the notes. Empty text clears them. |
| Prepend notes | `prepend-notes` | Text | Added before the existing notes. |
| Append notes | `append-notes` | Text | Added after the existing notes. |
| When: a date | `when` | Calendar date | Section 5. |
| When: this evening, anytime, someday | `when` | `evening`, `anytime`, `someday` | Section 5. |
| Reminder | `when` | `@HH:MM` after the day | Section 5. |
| Deadline | `deadline` | Calendar date | An unset date sets nothing. |
| Clear deadline | `deadline` | Empty value | Removes the deadline. |
| Tags | `tags` | Tag list | Replaces all tags. An empty list clears them. |
| Add tags | `add-tags` | Tag list | Adds without replacing. |
| Checklist items | `checklist-items` | Line list | Replaces the checklist. At most 100 items. An empty list clears it. |
| Prepend checklist items | `prepend-checklist-items` | Line list | Added at the top. The builder does not count these against the limit of 100. |
| Append checklist items | `append-checklist-items` | Line list | Added at the bottom. Not counted either. |
| List, by title | `list` | Text | Moves the todo to a project or area. |
| List, by identifier | `list-id` | Text | Moves the todo to a project or area. |
| Heading, by title | `heading` | Text | Moves the todo under a heading. |
| Heading, by identifier | `heading-id` | Text | Moves the todo under a heading. |
| Completed | `completed` | Boolean |  |
| Canceled | `canceled` | Boolean |  |
| Duplicate | `duplicate` | Boolean | Duplicates the todo before updating. |
| Reveal | `reveal` | Boolean | Navigates to the todo. |
| Creation date | `creation-date` | Timestamp |  |
| Completion date | `completion-date` | Timestamp |  |

#### `update-project`

Modifies an existing project. It has no duplicate, creation-date, or completion-date setting, and no checklist.

| Setting | URL parameter | Value format | Notes |
| --- | --- | --- | --- |
| Target | `id` | Text | Required. The project's identifier. An empty one is an error. |
| Token | `auth-token` | Text | Required. Supplied by the layer (section 4). |
| Title | `title` | Text, at most 4,000 characters | Replaces the title. |
| Notes | `notes` | Text, at most 10,000 characters | Replaces the notes. Empty text clears them. |
| Prepend notes | `prepend-notes` | Text |  |
| Append notes | `append-notes` | Text |  |
| When: a date | `when` | Calendar date | Section 5. |
| When: this evening, anytime, someday | `when` | `evening`, `anytime`, `someday` | Section 5. |
| Reminder | `when` | `@HH:MM` after the day | Section 5. |
| Deadline | `deadline` | Calendar date | An unset date sets nothing. |
| Clear deadline | `deadline` | Empty value | Removes the deadline. |
| Tags | `tags` | Tag list | Replaces all tags. An empty list clears them. |
| Add tags | `add-tags` | Tag list | Adds without replacing. |
| Area, by title | `area` | Text | Moves the project to an area. |
| Area, by identifier | `area-id` | Text | Moves the project to an area. |
| Completed | `completed` | Boolean | Things ignores `true` unless every child todo is completed or canceled and every heading is archived. |
| Canceled | `canceled` | Boolean |  |
| Reveal | `reveal` | Boolean | Navigates to the project. |

#### `show`

Navigates to an item or a list. No token.

| Setting | URL parameter | Value format | Notes |
| --- | --- | --- | --- |
| Item | `id` | Text | The identifier of a todo, project, area, or tag. |
| Built-in list | `id` | One of the list IDs of section 6 | Shares the parameter with the item setting. Whichever was set last wins. |
| Query | `query` | Text | Jumps to the area, project, or tag with that name. A todo cannot be shown by query; use its identifier or `search`. |
| Filter | `filter` | Tag list | Filters the shown list by tags. |

With no setting the URL is the bare `things:///show`.

#### `search`

Opens the app's search screen. No token.

| Setting | URL parameter | Value format | Notes |
| --- | --- | --- | --- |
| Query | `query` | Text | Optional. Without it the URL is the bare `things:///search`, which opens an empty search. |

`show` with a query and `search` are different things: the first jumps to the one area, project, or tag of that name, the second runs a full-text search.

### 9. The `json` command

`json` carries a JSON array in one parameter. It is the only command that can create a heading, create a checklist item that is already completed or canceled, or mix creations and updates in one call. No tool sends it yet; it is kept complete because it is the one path to what the single-item commands lack (RFC 017 section 4).

Parameters of the URL:

| Setting | URL parameter | Value format | Notes |
| --- | --- | --- | --- |
| Entries | `data` | A JSON array without insignificant whitespace, then percent-encoded like any other value | At least one entry. An empty batch is an error. |
| Token | `auth-token` | Text | Present only when an entry is an update (section 4). |
| Reveal | `reveal` | `true` | Navigates to the first item. Sent only when true; false omits the parameter, unlike the other commands. |

Each entry of the array is an object:

| Field | Value | Present |
| --- | --- | --- |
| `type` | `to-do` or `project` | Always |
| `operation` | `update` | Only on an update. A creation omits it, and Things reads a missing operation as `create`. |
| `id` | The target's identifier | Only on an update |
| `attributes` | An object holding the settings below | Always |

So a batch offers four kinds of entry: create a todo, create a project, update a todo, update a project. Either of the last two makes the whole batch need the token.

Attributes use JSON types, not the string forms of the query (section 7): a boolean is `true` or `false`, tags are an array of strings, a date is the string `yyyy-mm-dd`, a timestamp is an RFC 3339 string, and a reminder is folded into the `when` string exactly as in section 5.

Settings of a todo entry:

| Setting | Attribute | JSON value | Notes |
| --- | --- | --- | --- |
| Title | `title` | String | At most 4,000 characters. |
| Notes | `notes` | String | At most 10,000 characters. |
| When | `when` | String | A date, or `evening`, `anytime`, `someday`. A reminder appends `@HH:MM`. |
| Deadline | `deadline` | String | `yyyy-mm-dd`. |
| Tags | `tags` | Array of strings | A tag that contains a comma is rejected here too. |
| Checklist | `checklist-items` | Array of checklist items | At most 100. Each item has a title and may be completed or canceled. |
| List | `list` or `list-id` | String | By title or by identifier. |
| Heading | `heading` or `heading-id` | String | By title or by identifier. |
| Completed, canceled | `completed`, `canceled` | Boolean |  |
| Creation date, completion date | `creation-date`, `completion-date` | String | RFC 3339. |
| Prepend notes, append notes | `prepend-notes`, `append-notes` | String | Update only. |
| Add tags | `add-tags` | Array of strings | Update only. |
| Prepend checklist items, append checklist items | `prepend-checklist-items`, `append-checklist-items` | Array of checklist items | Update only. At most 100 each. The items are added open. |

A checklist item is the object `{"type": "checklist-item", "attributes": {"title": "..."}}`. Its attributes gain `"completed": true` or `"canceled": true` only when the item is in that state; an open item carries the title alone.

Settings of a project entry:

| Setting | Attribute | JSON value | Notes |
| --- | --- | --- | --- |
| Title | `title` | String | At most 4,000 characters. |
| Notes | `notes` | String | At most 10,000 characters. |
| When | `when` | String | As for a todo, including the reminder. |
| Deadline | `deadline` | String | `yyyy-mm-dd`. |
| Tags | `tags` | Array of strings |  |
| Area | `area` or `area-id` | String | By title or by identifier. |
| Completed, canceled | `completed`, `canceled` | Boolean |  |
| Creation date, completion date | `creation-date`, `completion-date` | String | RFC 3339. |
| Prepend notes, append notes | `prepend-notes`, `append-notes` | String | Update only. |
| Add tags | `add-tags` | Array of strings | Update only. |
| Children | `items` | Array of todos and headings | Creation only. |

`items` holds the project's todos and headings in the order they were added. A child todo is `{"type": "to-do", "attributes": {...}}` with the todo attributes above. A heading is `{"type": "heading", "attributes": {"title": "..."}}`, its title at most 4,000 characters. Things files a todo under the heading that precedes it, so todos that belong to no heading come before the first heading. This is the only way the URL scheme can create a heading.

A batch entry cannot set what exists only as a query parameter of the single-item commands: `titles`, `show-quick-entry`, `duplicate`, and a reveal of its own. It also has no setting that clears a deadline.

The builder does not police the "update only" and "creation only" notes. Such an attribute on the wrong kind of entry is serialized as given, and Appendix A.3 says what Things does with it.

### 10. Execution

A built URL is run by starting a process through `run`. There are two ways to do it, and the kind of operation picks the default.

| Mode | Command | Effect |
| --- | --- | --- |
| Foreground | `open` with the URL as its argument | macOS hands the URL to Things and brings the app forward. |
| Background | `osascript -e` with the script `tell application "Things3" to open location "URL"` | Things handles the URL without being activated, so the user's focus stays where it was. |

| Operation | Commands | Default | Why |
| --- | --- | --- | --- |
| Navigation | `show`, `search` | Foreground | The caller wants to look at something. |
| Create and update | `add`, `add-project`, `update`, `update-project`, `json` | Background | A write should be silent and must not steal focus. |

Each kind can also be run the other way, a write in the foreground or a navigation in the background. The tools and the CLI use only the defaults. The Go implementation never asks `open` to stay in the background: wherever it avoids taking focus it uses the `osascript` form. RFC 022 section 2 keeps `osascript` wherever the Go version uses it, which is every background execution.

Further rules:

- **Fire and forget.** A process that exits successfully means the URL was handed over, not that Things applied it. Confirmation is a separate step (RFC 022 section 3).
- **Failure text.** The process's standard error is captured. When the process fails, the error says that URL scheme execution failed and includes the captured text, trimmed, so that a denied automation permission can be told apart from a malformed URL. Text that is empty or only whitespace adds nothing.
- **Quoting.** In the background mode the URL sits inside a double-quoted AppleScript string. The encoding of section 7 leaves no quote or backslash in a URL; if one ever appeared it would have to be escaped.
- **Not on the cloud backend.** There `open` builds the URL and returns it with `opened: false` (RFC 022 section 4). The link works on any of the user's devices that has Things.
- **Not in read-only mode.** Read-only is defined as never executing the URL scheme, which is why `open` is not registered there (RFC 014, RFC 022 section 5).

### 11. Error conditions

Validation happens in the builder, before a process is started. The "Reported as" column is the tool error contract of RFC 014; in the CLI every row is exit code 1.

| Condition | Detected | Reported as |
| --- | --- | --- |
| A title is longer than 4,000 characters: `title`, any entry of `titles`, a heading title in `json` | Building | `invalid_input` |
| Notes are longer than 10,000 characters | Building | `invalid_input` |
| A checklist has more than 100 items: `checklist-items` in the query, any of the three checklist attributes in `json` | Building | `invalid_input` |
| A tag contains a comma: `tags`, `add-tags`, `filter` | Building | `invalid_input` |
| A checklist item contains a newline, in any of the three checklist parameters of the query | Building | `invalid_input` |
| A title in `titles` or `to-dos` contains a newline | Building | `invalid_input` |
| A reminder hour is outside 0 to 23 or a minute outside 0 to 59 | Building | `invalid_input` |
| A reminder is combined with someday or anytime | Building | `invalid_input` |
| The `when` argument is none of the six accepted forms | Before building | `invalid_input` |
| An update has no target identifier | Building | `execution_failed`; not reachable from a tool, which always passes a resolved identifier |
| A `json` batch has no entries | Building | `execution_failed`; not reachable from a tool |
| The token is missing or empty | Building an update | `execution_failed`, with the hint to enable Things URLs |
| The token cannot be read from the database | Building an update | `execution_failed` |
| The process fails | Executing | `execution_failed`, with the process's error text. The CLI adds that write commands require macOS with Things installed. |

The split in the last column is deliberate. A validation failure is the caller's to fix. A token or process failure is the environment's, and must not be disguised as bad input.

### 12. Data types and rate limits

From the official documentation (Appendix A.4 has the long form):

| Type     | Format                           | Example                |
| -------- | -------------------------------- | ---------------------- |
| string   | Percent-encoded, max 4000 chars  | `Buy%20milk`           |
| notes    | Percent-encoded, max 10000 chars | Long text              |
| date     | `yyyy-mm-dd` or keyword          | `2024-12-25`, `today`  |
| time     | `HH:MM` or `H:MMAM/PM`           | `21:30`, `9:30PM`      |
| datetime | `date@time`                      | `2024-12-25@14:00`     |
| ISO8601  | RFC 3339                         | `2024-12-25T14:30:00Z` |
| boolean  | `true` or `false`                | Case-sensitive         |

Rate limit:

- Things accepts at most 250 items per 10 seconds through the `add` command.
- The layer documents the limit and does not enforce it. A caller that creates items in bulk paces itself against the two numbers: 250 items, in a window of 10 seconds.

### 13. Limits of the URL scheme

These are hard boundaries of the local backend. They are stated to the caller, never worked around (RFC 022 section 2).

| Limit | Consequence |
| --- | --- |
| No command deletes or trashes an item | No tool offers it on the local backend. |
| No command moves an item back to the Inbox | `move` rejects the request (RFC 012). |
| A checklist is replaced or extended, never edited in place | Items can be replaced as a whole, prepended, or appended. An existing item cannot be checked off, renamed, or removed on its own. An item's state can be set only when it is created, through `json`. |
| A repeating series is read-only | Things refuses `when`, `deadline`, `completed`, `canceled`, `completion-date`, and `duplicate` on one (Appendix A.2.3). A repeating template is refused as a write target before any URL is built (RFC 015). |
| A trashed item cannot be modified | Refused as a write target in the same way (RFC 015). |
| Tags are never created | An unknown tag in `tags` or `add-tags` is ignored by Things without an error. |
| A project completes only when its children are done | `completed=true` on a project is ignored unless every child todo is completed or canceled and every heading is archived. |
| Headings are created only through `json`, when the project is created | Section 9. |
| Nothing is acknowledged | The scheme is fire and forget and x-callback-url is not used, so nothing reports success, failure, or the identifier of a created item. `core/verify` polls the database instead (RFC 022 section 3). |
| The Trash has no list ID | `open` cannot navigate to it (section 6). |
| Future creation and completion dates are ignored | Appendix A.2.1. |
| Updates need Things URLs enabled | Without it there is no token (section 4). |
| Lengths and counts | Title 4,000 characters, notes 10,000, checklist 100 items (Appendix A.7). |
| Rate | 250 items per 10 seconds (section 12). |

The cloud backend is not bound by most of these, which is the subject of RFC 021 and not of this document.

### 14. From tool call to URL

The tools never write a parameter themselves. They choose builder settings, directly or through `core/change`.

| Tool | Command | Settings sent |
| --- | --- | --- |
| `add_todo` | `add` | `title`; when given, `notes`, `when` (with the reminder), `deadline`, `tags`, `checklist-items`; `list-id` for a project or an area; `list-id` and `heading-id` for a heading in a project |
| `add_project` | `add-project` | `title`; when given, `notes`, `when` (with the reminder), `deadline`, `tags`, `area-id`, `to-dos` |
| `complete` | `update` or `update-project` | Completed: `completed=true`. Canceled: `canceled=true`. Incomplete, which reopens: `completed=false` and `canceled=false`. |
| `schedule` | `update` or `update-project` | `when`, with the reminder folded in when one is given |
| `move` | `update` or `update-project` | A todo to a project or to an area: `list-id`. A project to an area: `area-id`. |
| `edit` | `update` or `update-project` | The table below |
| `open` | `show` or `search` | A target: `show` with `id` set to the item's identifier. A view: `show` with `id` set to a list ID (section 6). A query: `search` with `query`. |

`edit` and `schedule` go through `core/change`: the tool's parameters become a description of the change (the fields to set, add to, or clear), and the local renderer turns that description into settings of the update builder (RFC 022 section 2). The fields are those of RFC 017 section 2.

| Change | Parameter sent |
| --- | --- |
| Set the title | `title` |
| Set the notes | `notes` |
| Clear the notes | `notes` with an empty value |
| Prepend to, append to the notes | `prepend-notes`, `append-notes` |
| Set the deadline | `deadline` |
| Clear the deadline | `deadline` with an empty value |
| Set the tags | `tags` |
| Clear the tags | `tags` with an empty value |
| Add tags | `add-tags` |
| Set the checklist (todos only) | `checklist-items` |
| Clear the checklist | `checklist-items` with an empty value |
| Prepend to, append to the checklist | `prepend-checklist-items`, `append-checklist-items` |
| Set the reminder | `when`, as the day the item already has followed by `@HH:MM` |

The last row is the one rule that exists only because of the URL scheme, and it lives in the local renderer, not in `core/change` (RFC 022 section 2). A reminder travels inside `when`, so sending one also sends a day. The renderer re-sends the day the item is scheduled for; for a todo in This Evening it sends `evening`, so the todo stays there; and for an item with no scheduled day it rejects the edit as invalid input, because sending the reminder alone would move the item to today.

### 15. URL examples

Each example gives the settings and the URL they produce. The URLs were produced by the Go implementation and are the kind of pair the golden files of RFC 022 section 7 hold. Parameters appear in alphabetical order because that is what the Go implementation emits; the order is not significant. `TOKEN` stands for the authorization token.

Creating todos:

```text
settings  title "Buy groceries"; when 2026-12-20
url       things:///add?title=Buy%20groceries&when=2026-12-20

settings  title "Review PR #123"; notes "Check the authentication changes"; when 2026-12-21;
          deadline 2026-12-31; tags work, urgent;
          checklist items "Check tests", "Review security", "Add comments";
          list by identifier project-uuid; reveal true
url       things:///add?checklist-items=Check%20tests%0AReview%20security%0AAdd%20comments&deadline=2026-12-31&list-id=project-uuid&notes=Check%20the%20authentication%20changes&reveal=true&tags=work%2Curgent&title=Review%20PR%20%23123&when=2026-12-21

settings  title "Draft outline"; list by identifier project-uuid; heading by identifier heading-uuid
url       things:///add?heading-id=heading-uuid&list-id=project-uuid&title=Draft%20outline

settings  titles "Milk", "Bread", "Eggs"
url       things:///add?titles=Milk%0ABread%0AEggs

settings  title "C++ & C# = 100% fun?"
url       things:///add?title=C%2B%2B%20%26%20C%23%20%3D%20100%25%20fun%3F
```

Scheduling values:

```text
settings  title "Learn Rust"; when someday
url       things:///add?title=Learn%20Rust&when=someday

settings  title "Learn Rust"; when anytime
url       things:///add?title=Learn%20Rust&when=anytime

settings  title "Call dentist"; when 2026-12-20; reminder 14:30
url       things:///add?title=Call%20dentist&when=2026-12-20%4014%3A30

settings  title "Call dentist"; reminder 09:05; no day
url       things:///add?title=Call%20dentist&when=today%4009%3A05

settings  title "T"; when this evening; reminder 18:30
url       things:///add?title=T&when=evening%4018%3A30

settings  title "T"; creation date 2026-06-15T10:30:00Z; completion date 2026-06-15T10:30:00+08:00
url       things:///add?completion-date=2026-06-15T10%3A30%3A00%2B08%3A00&creation-date=2026-06-15T10%3A30%3A00Z&title=T
```

Creating a project:

```text
settings  title "Q1 Planning"; notes "Quarterly planning"; when anytime; tags planning, 2027;
          todos "Define goals", "Create timeline", "Assign owners";
          area by identifier area-uuid; reveal true
url       things:///add-project?area-id=area-uuid&notes=Quarterly%20planning&reveal=true&tags=planning%2C2027&title=Q1%20Planning&to-dos=Define%20goals%0ACreate%20timeline%0AAssign%20owners&when=anytime
```

Updating todos:

```text
settings  target task-uuid; completed true
url       things:///update?auth-token=TOKEN&completed=true&id=task-uuid

settings  target task-uuid; completed false; canceled false
url       things:///update?auth-token=TOKEN&canceled=false&completed=false&id=task-uuid

settings  target task-uuid; append notes: two newlines, then "Update: discussed with team";
          add tags reviewed, approved
url       things:///update?add-tags=reviewed%2Capproved&append-notes=%0A%0AUpdate%3A%20discussed%20with%20team&auth-token=TOKEN&id=task-uuid

settings  target task-uuid; clear deadline
url       things:///update?auth-token=TOKEN&deadline=&id=task-uuid

settings  target task-uuid; notes ""; tags, empty list; checklist items, empty list
url       things:///update?auth-token=TOKEN&checklist-items=&id=task-uuid&notes=&tags=

settings  target task-uuid; list by identifier project-uuid
url       things:///update?auth-token=TOKEN&id=task-uuid&list-id=project-uuid

settings  target task-uuid; when 2026-12-21; reminder 09:00
url       things:///update?auth-token=TOKEN&id=task-uuid&when=2026-12-21%4009%3A00
```

Updating projects:

```text
settings  target project-uuid; area by identifier area-uuid
url       things:///update-project?area-id=area-uuid&auth-token=TOKEN&id=project-uuid

settings  target project-uuid; canceled true
url       things:///update-project?auth-token=TOKEN&canceled=true&id=project-uuid
```

Showing lists and items, and searching:

```text
settings  none
url       things:///show

settings  built-in list today
url       things:///show?id=today

settings  built-in list all-projects
url       things:///show?id=all-projects

settings  item item-uuid
url       things:///show?id=item-uuid

settings  query "My Project"; filter urgent, high-priority
url       things:///show?filter=urgent%2Chigh-priority&query=My%20Project

settings  query "meeting notes"
url       things:///search?query=meeting%20notes

settings  no query
url       things:///search
```

A batch with one creation needs no token. The value of `data` decodes to `[{"attributes":{"title":"New task"},"type":"to-do"}]`.

```text
settings  create todo: title "New task"
url       things:///json?data=%5B%7B%22attributes%22%3A%7B%22title%22%3A%22New%20task%22%7D%2C%22type%22%3A%22to-do%22%7D%5D
```

A batch of creations with reveal: two todos, and a project holding a todo without a heading, a heading, and a todo under it whose checklist items carry their own state. The URL is `things:///json?data=...&reveal=true`, where `data` is the percent-encoded form of the array below with its whitespace removed.

```json
[
  {
    "type": "to-do",
    "attributes": { "title": "First task", "when": "2026-12-20" }
  },
  {
    "type": "to-do",
    "attributes": {
      "title": "Second task",
      "when": "evening@18:30",
      "tags": ["work", "urgent"]
    }
  },
  {
    "type": "project",
    "attributes": {
      "title": "New Project",
      "notes": "Project description",
      "items": [
        { "type": "to-do", "attributes": { "title": "Loose todo" } },
        { "type": "heading", "attributes": { "title": "Phase 1" } },
        {
          "type": "to-do",
          "attributes": {
            "title": "Under heading",
            "checklist-items": [
              { "type": "checklist-item", "attributes": { "title": "one" } },
              {
                "type": "checklist-item",
                "attributes": { "title": "two", "completed": true }
              },
              {
                "type": "checklist-item",
                "attributes": { "title": "three", "canceled": true }
              }
            ]
          }
        }
      ]
    }
  }
]
```

A batch that mixes a creation with updates. The URL is `things:///json?auth-token=TOKEN&data=...`, the token being present because of the updates.

```json
[
  { "type": "to-do", "attributes": { "title": "New task" } },
  {
    "type": "to-do",
    "operation": "update",
    "id": "existing-uuid",
    "attributes": {
      "completed": true,
      "append-checklist-items": [
        { "type": "checklist-item", "attributes": { "title": "later" } }
      ]
    }
  },
  {
    "type": "project",
    "operation": "update",
    "id": "project-uuid",
    "attributes": { "add-tags": ["x"] }
  }
]
```

### 16. Principles

| Principle | What it means here |
| --- | --- |
| Building is independent of the database | A URL is built from settings alone. The one thing taken from the database is the token, through a supplied reader. |
| The token is an explicit dependency | An update builder is created with its token source. A creation has none. |
| Defaults follow intent | Navigation comes to the foreground because the caller wants to look. A write stays in the background because it should be silent. |
| Closed value sets | Commands, `when` keywords, and list IDs are fixed sets, not free text. |
| Reject before sending | Things misreads a bad value without an error, so the builder refuses what it can detect. |
| Repeatable builds | Building never changes the builder. Building twice gives the same URL, with a reminder folded in once. |

### 17. Tests

The strategy is that of RFC 022 section 7.

- No test runs `open` or `osascript`, and no test needs Things installed. The `run` dependency is replaced by a recorder that captures the command it was asked to start.
- **URL golden files.** A generator in the Go test suite, run on `main`, records the URL each write tool produces over a fixed matrix of arguments. The TypeScript builders must produce the same URLs. A URL is compared after parsing, as a command and a set of parameters, so that parameter order does not matter.
- Confirmation of writes and end-to-end checks against a live Things app are covered by RFC 022, not here.

The tool matrix cannot reach settings that no tool sends: `titles`, placement by title, `show-quick-entry`, `duplicate`, the two timestamps, `show` with `query` and `filter`, and the whole of `json`. Those are covered by cases at the level of the builders: the pairs of section 15, and the rules below, each of which the Go test suite already protects.

| Rule | Case |
| --- | --- |
| A reminder is folded in once | Building the same builder twice, with a date of 2025-01-02 and a reminder of 15:00, gives identical URLs whose `when` is `2025-01-02@15:00`. Holds for `add`, `add-project`, `update`, and `update-project`. |
| A reminder defaults its day | A reminder of 08:05 with no day gives `today@08:05`. |
| A reminder needs a day | Someday or anytime with a reminder is rejected on all four builders. |
| This evening can carry a reminder | This evening with 18:30 gives `evening@18:30`. |
| Lengths count characters, not bytes | A title of 2,000 three-byte characters and notes of 10,000 of them are accepted. A title of 4,001 characters is rejected. Each entry of `titles` is checked on its own. |
| Separators cannot be injected | A tag with a comma is rejected in `tags`, `add-tags`, and `filter`; a checklist item with a newline in all three checklist parameters; a title with a newline in `titles` and `to-dos`. Clean values still join as `home,work` and as two lines. |
| Spaces and plus signs | `Hello World` contains `%20` and no `+`. `C++` becomes `C%2B%2B`. |
| Unset dates set nothing | An unset date for when or for the deadline leaves the parameter absent. |
| An update carries its target and token | `update` for `uuid-123` with completed true parses to `id=uuid-123`, `auth-token` equal to the token, and `completed=true`. |
| A batch needs the token only for updates | A batch of creations builds with a token source that fails, never calls it, and has no `auth-token`. A batch with an update fails with that source. A mixed batch carries the token. |
| The token is read once | Two builds of the same update read the token a single time. |
| An empty token fails at once | The first read that returns nothing is the error; there is no second read. An error from the token source is passed on unchanged. |
| An empty batch is an error | A `json` builder with no entries produces no URL. |
| Failure text | A process failure includes its captured standard error; empty or whitespace-only text adds nothing; the underlying error stays identifiable. |

## Implementation Notes

- **Order.** `open` arrives with the read tools in phase 2 of RFC 018 and needs the `show` and `search` builders and execution. The other builders arrive with the write tools in phase 3 (RFC 022, Implementation Notes).
- **Behavior and accident.** The encoding of section 7, the validation of section 11, and the execution of section 10 are behavior. Three things the Go implementation does are incidental and are not required: parameters in alphabetical order; the `?` that the two creation builders emit even with no settings (`things:///add?`); and the way `data` is serialized, with object keys in alphabetical order and the characters `<`, `>`, `&` inside strings written as six-character Unicode escapes (a backslash, `u`, and `003c`, `003e`, or `0026`). The golden comparison parses the URL first. For a `json` URL the value of `data` should likewise be compared as parsed JSON, or these details become requirements by accident.
- **`today` and `tomorrow` in golden files.** The Go implementation resolves the two keywords from the system clock, not from the pinned clock that governs the read model. A golden matrix that includes either one records the day the generator ran. The matrix must use explicit dates, or the generator must pin that clock too.
- **Counting characters.** Length limits are counted in Unicode code points. Counting bytes rejects non-Latin text at a third of the limit, and counting UTF-16 code units miscounts characters outside the Basic Multilingual Plane.
- **Verified against the app.** The writes that RFC 017 added to the tools were executed against Things 3.24.1 on a scratch todo and project: the four checklist operations, prepending to and clearing notes, clearing tags, a reminder on a todo and on a project, and `when=anytime` on `update`.
- **The appendix** is a copy of the official documentation as of 2024-12. When Cultured Code changes it, the appendix is updated and sections 3 to 9 are checked against it.

References:

- RFC 018 (the rewrite), RFC 022 (the local backend: writes, confirmation, `open`, tests), RFC 021 (cloud writes, which do not use the scheme)
- RFC 014 (tool error contract), RFC 015 (write targets that are refused), RFC 017 (the edit surface and batch creation)
- [Things URL Scheme Documentation](https://culturedcode.com/things/support/articles/2803573/)
- [RFC 3986 - URI Generic Syntax](https://datatracker.ietf.org/doc/html/rfc3986/)

## Appendix A: Things 3 Official URL Scheme Reference

> **Source:** [https://culturedcode.com/things/support/articles/2803573/](https://culturedcode.com/things/support/articles/2803573/)
>
> **Last Updated:** 2024-12 (Document version for this RFC)
>
> This appendix contains the complete official documentation from Cultured Code. If the official documentation changes in the future, this section should be updated accordingly.

### A.1 Overview

Things uses custom URLs to enable external apps and scripts to interact with the task manager. The basic URL format is:

```
things:///commandName?parameter1=value1&parameter2=value2
```

The scheme supports x-callback-url conventions for `x-success`, `x-error`, and `x-cancel` callbacks.

### A.2 Commands

#### A.2.1 add - Create To-Dos

Creates individual tasks or multiple tasks at once.

| Parameter | Type | Description |
| --- | --- | --- |
| `title` | string | Task name (max 4,000 chars) |
| `titles` | string | Multiple tasks, newline-separated |
| `notes` | string | Task description (max 10,000 chars) |
| `when` | date/time | Schedule: `today`, `tomorrow`, `evening`, `anytime`, `someday`, or `yyyy-mm-dd` |
| `deadline` | date string | Due date in `yyyy-mm-dd` format |
| `tags` | string | Comma-separated tags (must exist in Things) |
| `checklist-items` | string | Newline-separated sub-tasks (max 100 items) |
| `list` | string | Target project or area name |
| `list-id` | string | Target project or area UUID (overrides `list`) |
| `heading` | string | Section title within a project |
| `heading-id` | string | Section UUID (overrides `heading`) |
| `completed` | boolean | Task completion status |
| `canceled` | boolean | Task canceled status (overrides `completed`) |
| `show-quick-entry` | boolean | Display quick entry dialog instead of adding directly |
| `reveal` | boolean | Navigate to newly created task |
| `creation-date` | ISO8601 | Creation timestamp (future dates ignored) |
| `completion-date` | ISO8601 | Completion timestamp (future dates ignored) |

**Rate Limit:** Maximum 250 items per 10 seconds.

**Return Parameter:** `x-things-id` - Comma-separated IDs of created tasks.

#### A.2.2 add-project - Create Projects

Creates new projects with optional nested to-dos.

| Parameter         | Type        | Description                            |
| ----------------- | ----------- | -------------------------------------- |
| `title`           | string      | Project name                           |
| `notes`           | string      | Project description (max 10,000 chars) |
| `when`            | date/time   | Start date                             |
| `deadline`        | date string | Due date                               |
| `tags`            | string      | Comma-separated tags                   |
| `area`            | string      | Parent area name                       |
| `area-id`         | string      | Parent area UUID (overrides `area`)    |
| `to-dos`          | string      | Newline-separated child task titles    |
| `completed`       | boolean     | Project completion status              |
| `canceled`        | boolean     | Project canceled status                |
| `reveal`          | boolean     | Navigate to new project                |
| `creation-date`   | ISO8601     | Creation timestamp                     |
| `completion-date` | ISO8601     | Completion timestamp                   |

**Return Parameter:** `x-things-id` - Project ID.

#### A.2.3 update - Modify Existing To-Dos

**Requires Authentication:** `auth-token` parameter is mandatory.

| Parameter                 | Type        | Description                        |
| ------------------------- | ----------- | ---------------------------------- |
| `id`                      | string      | **Required** - Target task UUID    |
| `auth-token`              | string      | **Required** - Authorization token |
| `title`                   | string      | Replace task name                  |
| `notes`                   | string      | Replace notes                      |
| `prepend-notes`           | string      | Prepend to existing notes          |
| `append-notes`            | string      | Append to existing notes           |
| `when`                    | date/time   | Reschedule task                    |
| `deadline`                | date string | Set due date (empty value clears)  |
| `tags`                    | string      | Replace all tags                   |
| `add-tags`                | string      | Add tags without replacing         |
| `checklist-items`         | string      | Replace checklist                  |
| `prepend-checklist-items` | string      | Prepend checklist items            |
| `append-checklist-items`  | string      | Append checklist items             |
| `list`                    | string      | Move to project/area by name       |
| `list-id`                 | string      | Move to project/area by UUID       |
| `heading`                 | string      | Move to section by name            |
| `heading-id`              | string      | Move to section by UUID            |
| `completed`               | boolean     | Completion status                  |
| `canceled`                | boolean     | Canceled status                    |
| `duplicate`               | boolean     | Duplicate before updating          |
| `reveal`                  | boolean     | Navigate to item                   |
| `creation-date`           | ISO8601     | Creation timestamp                 |
| `completion-date`         | ISO8601     | Completion timestamp               |

**Clearing Values:** Include parameter with `=` but no value (e.g., `&deadline=`).

**Repeating Task Restrictions:** Cannot update `when`, `deadline`, `completed`, `canceled`, or `completion-date`; cannot duplicate.

**Return Parameter:** `x-things-id`

#### A.2.4 update-project - Modify Existing Projects

**Requires Authentication:** `auth-token` parameter is mandatory.

| Parameter       | Type        | Description                        |
| --------------- | ----------- | ---------------------------------- |
| `id`            | string      | **Required** - Project UUID        |
| `auth-token`    | string      | **Required** - Authorization token |
| `title`         | string      | Replace project name               |
| `notes`         | string      | Replace notes                      |
| `prepend-notes` | string      | Prepend to notes                   |
| `append-notes`  | string      | Append to notes                    |
| `when`          | date/time   | Reschedule                         |
| `deadline`      | date string | Set due date                       |
| `tags`          | string      | Replace all tags                   |
| `add-tags`      | string      | Add tags                           |
| `area`          | string      | Move to area by name               |
| `area-id`       | string      | Move to area by UUID               |
| `completed`     | boolean     | Completion status                  |
| `canceled`      | boolean     | Canceled status                    |
| `reveal`        | boolean     | Navigate to project                |

**Project Completion Constraint:** Setting `completed=true` is ignored unless all child to-dos are completed or canceled and all child headings are archived.

**Repeating Project Restrictions:** Same as repeating tasks.

#### A.2.5 show - Navigate and Display

Opens specific lists, projects, areas, or to-dos.

| Parameter | Type   | Description                         |
| --------- | ------ | ----------------------------------- |
| `id`      | string | Target UUID or built-in list ID     |
| `query`   | string | Search for area/project/tag by name |
| `filter`  | string | Comma-separated tag filter          |

**Built-in List IDs:**

| ID                | Description     |
| ----------------- | --------------- |
| `inbox`           | Inbox           |
| `today`           | Today           |
| `anytime`         | Anytime         |
| `upcoming`        | Upcoming        |
| `someday`         | Someday         |
| `logbook`         | Logbook         |
| `tomorrow`        | Tomorrow        |
| `deadlines`       | Deadlines       |
| `repeating`       | Repeating       |
| `all-projects`    | All Projects    |
| `logged-projects` | Logged Projects |

**Note:** Tasks cannot be shown using the `query` parameter; use `id` parameter or `search` command instead.

#### A.2.6 search - Invoke Search Interface

Displays search screen with optional query.

| Parameter | Type   | Description            |
| --------- | ------ | ---------------------- |
| `query`   | string | Search term (optional) |

#### A.2.7 version - Report Version Information

No parameters required.

**Return Parameters:**

- `x-things-scheme-version` - URL Scheme version
- `x-things-client-version` - Things app version

#### A.2.8 json - Advanced Data Import

Enables sophisticated multi-item creation and updates via JSON structures.

| Parameter    | Type        | Description                    |
| ------------ | ----------- | ------------------------------ |
| `data`       | JSON string | URL-encoded JSON array         |
| `auth-token` | string      | Required for update operations |
| `reveal`     | boolean     | Navigate to first created item |

**Return Parameter:** `x-things-ids` - JSON array of created IDs.

### A.3 JSON Command Structure

#### A.3.1 Basic Structure

```json
[
  {
    "type": "to-do" | "project" | "heading" | "checklist-item",
    "operation": "create" | "update",
    "id": "UUID",
    "attributes": { /* type-specific properties */ }
  }
]
```

#### A.3.2 To-Do Attributes

| Attribute                 | Type     | Create | Update |
| ------------------------- | -------- | ------ | ------ |
| `title`                   | string   | Yes    | Yes    |
| `notes`                   | string   | Yes    | Yes    |
| `when`                    | date     | Yes    | Yes    |
| `deadline`                | date     | Yes    | Yes    |
| `tags`                    | string[] | Yes    | Yes    |
| `checklist-items`         | object[] | Yes    | Yes    |
| `list` / `list-id`        | string   | Yes    | Yes    |
| `heading` / `heading-id`  | string   | Yes    | Yes    |
| `completed`               | boolean  | Yes    | Yes    |
| `canceled`                | boolean  | Yes    | Yes    |
| `creation-date`           | ISO8601  | Yes    | Yes    |
| `completion-date`         | ISO8601  | Yes    | Yes    |
| `prepend-notes`           | string   | No     | Yes    |
| `append-notes`            | string   | No     | Yes    |
| `add-tags`                | string[] | No     | Yes    |
| `prepend-checklist-items` | object[] | No     | Yes    |
| `append-checklist-items`  | object[] | No     | Yes    |

#### A.3.3 Project Attributes

| Attribute          | Type     | Create | Update |
| ------------------ | -------- | ------ | ------ |
| `title`            | string   | Yes    | Yes    |
| `notes`            | string   | Yes    | Yes    |
| `when`             | date     | Yes    | Yes    |
| `deadline`         | date     | Yes    | Yes    |
| `tags`             | string[] | Yes    | Yes    |
| `area` / `area-id` | string   | Yes    | Yes    |
| `items`            | object[] | Yes    | No     |
| `completed`        | boolean  | Yes    | Yes    |
| `canceled`         | boolean  | Yes    | Yes    |
| `creation-date`    | ISO8601  | Yes    | Yes    |
| `completion-date`  | ISO8601  | Yes    | Yes    |
| `prepend-notes`    | string   | No     | Yes    |
| `append-notes`     | string   | No     | Yes    |
| `add-tags`         | string[] | No     | Yes    |

#### A.3.4 Heading Attributes

| Attribute | Type | Description |
| --- | --- | --- |
| `title` | string | Heading name |
| `archived` | boolean | Archive status (ignored unless all sub-tasks completed/canceled) |

#### A.3.5 Checklist Item Attributes

| Attribute   | Type    | Description       |
| ----------- | ------- | ----------------- |
| `title`     | string  | Item text         |
| `completed` | boolean | Completion status |
| `canceled`  | boolean | Canceled status   |

### A.4 Data Types

| Type | Format | Examples | Notes |
| --- | --- | --- | --- |
| string | Percent-encoded | `Buy%20milk` | Max 4,000 chars (10,000 for notes) |
| date string | `yyyy-mm-dd` | `2024-12-25` | Or keywords: `today`, `tomorrow` |
| date string | Natural language | `in 3 days`, `next tuesday` | English only |
| time string | `HH:MM` (24-hour) | `14:30` | Local timezone |
| time string | `H:MMAM/PM` | `2:30PM` | 12-hour format |
| date time string | `yyyy-mm-dd@HH:MM` | `2024-12-25@14:30` | Date and time with `@` |
| ISO8601 | RFC 3339 | `2024-12-25T14:30:00Z` | For creation/completion dates |
| boolean | `true` / `false` | `true` | Case-sensitive |
| JSON string | Valid JSON | `[{"type":"to-do"}]` | Must be URL-encoded |

### A.5 Authentication

**Retrieving the Auth Token:**

- **Mac:** Things -> Settings -> General -> Enable Things URLs -> Manage
- **iOS:** Settings -> General -> Things URLs

**Commands Requiring Authentication:**

- `update`
- `update-project`
- `json` (when containing update operations)

### A.6 Getting Item IDs

**For To-Dos:**

- Mac: Control-click -> Share -> Copy Link
- iOS: Open task -> toolbar -> Share -> Copy Link

**For Lists/Projects/Areas:**

- Mac: Control-click in sidebar -> Share -> Copy Link
- iOS: Navigate to list -> top-right -> Share -> Copy Link

### A.7 Constraints and Limitations

| Constraint         | Value        | Notes                                  |
| ------------------ | ------------ | -------------------------------------- |
| String max length  | 4,000 chars  | Except notes                           |
| Notes max length   | 10,000 chars |                                        |
| Checklist items    | 100 max      | Per to-do                              |
| Add rate limit     | 250 items    | Per 10 seconds                         |
| Future dates       | Rejected     | For creation-date, completion-date     |
| Repeating tasks    | Limited      | Cannot update when/deadline/completion |
| Project completion | Conditional  | Requires all children completed        |

### A.8 URL Encoding Requirements

All parameter values must be percent-encoded:

| Character | Encoding |
| --------- | -------- |
| Space     | `%20`    |
| Newline   | `%0a`    |
| Ampersand | `%26`    |
| Equals    | `%3D`    |
| Comma     | `%2C`    |

For JSON command, remove whitespace then URL-encode the entire JSON string.

### A.9 x-callback-url Support

All commands support x-callback-url convention:

| Callback    | Description                                            |
| ----------- | ------------------------------------------------------ |
| `x-success` | Called on successful completion with return parameters |
| `x-error`   | Called on error with `errorMessage` parameter          |
| `x-cancel`  | Called if user cancels operation                       |

**Common Return Parameters:**

- `x-things-id` - Single ID or comma-separated IDs
- `x-things-ids` - JSON array of IDs (json command only)
- `x-things-scheme-version` - URL Scheme version (version command)
- `x-things-client-version` - App version (version command)
