# RFC 013: CLI List Pagination and Container Context

Status: Specification (implemented in Go through v0.6.0; TypeScript port tracked in RFC 018) Author: @moonD4rk Date: 2026-07-02 Revised: 2026-12-16 (TypeScript rewrite, RFC 018)

## Summary

This RFC records three changes that make the CLI's list views usable at scale and truthful about repeating work. First, the `upcoming` view shows repeating tasks at their next occurrence, closing a gap where the view silently omitted every recurring item. Second, flat text rows gained a container segment (`@Project / Heading` or `@Area`) so a row is legible on its own without opening a detail view. Third, all list views share one options model: a fetch to tag-filter to sort to paginate pipeline, a text-only pagination footer, and a small set of flags (`--page`, `--all`, `--sort`, `--desc`, `--tag`) layered on top of `-n` and the output-format flags. It extends the global-flags and output sections of RFC 012, and supersedes that RFC's original flat-top-level-array rule for list commands: their `json`/`yaml` output is a self-describing `{items, total, page, pages}` envelope, and the default page size is a uniform 10 in every format. Nothing here changes the exit-code or write contracts. A later change promoted these list flags - and the output-format switch, now the mutually exclusive `--text`/`-j, --json`/`-y, --yaml` booleans that replaced the old `-o, --output` enum - to global flags, so every command accepts them while the list commands (now including `areas` and `tags`) honor them and the rest ignore them.

Later RFCs touched this one, and this revision applies them in place. RFC 016 redefined what the views contain and replaced the mixed-list row format, so section 1 keeps the reasoning and defers to RFC 016 for the membership and order of Upcoming. RFC 015 and RFC 017 corrected two facts stated here: the width of the year field in a packed date, and the encoding of the repeat rule. In the TypeScript rewrite of RFC 018 the CLI is ported in full and this RFC remains the specification of its lists. The pipeline is presentation over the list a view returns, so it is the same on either backend.

## Design

### 1. Upcoming includes repeating tasks

#### Why upcoming was empty of repeating tasks

Things never materializes the future occurrences of a repeating task as rows. A recurring todo is persisted as a single template row - the row whose `rt1_recurrenceRule` is non-NULL - and the actual recurrence schedule lives inside that column as an encoded rule. (This RFC first took the rule for an opaque binary blob. It is an XML property list in the app's database, and RFC 017 decodes it.) There is no row for "next Tuesday's instance" until Things itself rolls the series forward and writes one out. Because template rows are phantom (they represent a rule, not an actionable item), every default query excludes them with `rt1_recurrenceRule IS NULL`. The `upcoming` view was built on ordinary future-scheduled queries, so it inherited that exclusion and therefore could never surface a repeating task, even though the app's own Upcoming list shows each one at its next due date. The template row's own `startDate` is not the answer either: it is a bookkeeping anchor, not the next occurrence a user expects to see.

#### Next-occurrence-as-start-date

Things stores the one piece of expanded state the view needs in a dedicated column, `rt1_nextInstanceStartDate`: the packed date of the template's next occurrence. The design treats that column as the template's effective start date. When a query opts into templates, two things flip together: the recurring filter inverts from `rt1_recurrenceRule IS NULL` to `IS NOT NULL` so only templates are selected, and the start-date filter plus the selected start date are both remapped from `startDate` to `rt1_nextInstanceStartDate`. The remap in both the WHERE and the SELECT is what makes the rest of the stack oblivious: the decoded next-occurrence date flows through the same conversion as any ordinary start date, so a template comes back as an ordinary todo whose start date is its next occurrence. Since RFC 015 that holds for whichever query returns a template: its start date is always its next occurrence, and a `template` flag marks it.

The view first ran two queries - regular future-scheduled todos, and repeating templates whose next occurrence is in the future - and merged them, sorting ascending by start date with undated items last. RFC 016 replaced that composition with one membership rule and one order, and widened the view: Upcoming now also holds projects, unscheduled items filed under their future deadline, and, last, the series that have no next occurrence. RFC 016 is the contract for the view's members and order. What this section contributes, and RFC 016 keeps, is that a series appears once, at its next occurrence.

The composition lives in the read model (`core/readmodel`) rather than in the CLI because "Upcoming" is an app-defined semantic, not a presentation choice; the CLI simply renders whatever the view returns. The `repeating` SELECT expression was widened to flag templates as well as instances (`rt1_repeatingTemplate IS NOT NULL OR rt1_recurrenceRule IS NOT NULL`) so the surfaced template is flagged as repeating and prints the read-only `repeats` marker, consistent with how repeat instances are already shown. A series with no next occurrence is marked `repeats (paused)` or `repeats (ended)` (RFC 017).

On the cloud backend the replica has to supply the same column. RFC 019 section 3 lists `rt1_nextInstanceStartDate` among the columns with no known wire counterpart, and its spike settles whether the value is found on the wire or computed.

#### The single-next-occurrence limitation

Because only the next occurrence is stored, a repeating task appears in `upcoming` exactly once, at that next date - never as the full future series a calendar would draw. Expanding the recurrence rule into its complete schedule is deliberately out of scope, and stays so now that RFC 017 decodes the rule for display: expanding it would mean reimplementing Things' recurrence engine, and the resulting synthetic rows would have no UUIDs to address or verify against. Showing the single next occurrence matches both what the database actually knows and what the app's Upcoming list displays, so the CLI neither invents data nor hides the one occurrence that exists.

### 2. Container context in text rows

A flat text row previously showed only status, short UUID, title, and a date, which was ambiguous once a list mixed items from different projects. Rows now append a container segment: `@Project` (with `/ Heading` when the todo sits under a heading) if the item belongs to a project, else `@Area`, else nothing. The segment order on a row is fixed - title, then `| date`, then `| @container`, then `| #tags`, then `| repeats` - so columns line up across views. Views that already group by container turn the segment off (`anytime` groups by project/area and would otherwise repeat the header on every child row); every other list turns it on. A project row carries its `@Area`.

```
STATUS   UUID      TITLE
[ ]      5pUx6PES  Review pull requests | 2026-07-02 | @Work / Backend | #urgent
[ ]      A1b2C3d4  Call the dentist | due:2026-07-05 | @Errands | #errands
( )      3x1QqJqf  Website redesign | due:2026-08-01 | @Work
[x]      7F4vqUNi  Draft release notes | 2026-06-30
```

The date a row shows is the day the item was closed, else its deadline marked `due:`, else its start date. Since RFC 016 this is the one row format of every list: the shape of the status mark tells a todo (`[ ]`) from a project (`( )`), and the separate mixed-list format with a `TYPE` column, which this RFC first described, is gone. The container is the effective one (RFC 015): a todo under a heading reports that heading's project, and a todo inside a project reports the project's area.

JSON and YAML needed no change because the model objects already carry `project_uuid`/`project_title`, `heading_uuid`/`heading_title`, and `area_uuid`/`area_title` as first-class fields populated from the SQL join. Machine consumers could always read an item's container; only the compact one-line text form was dropping that information for brevity. The container segment is therefore a pure text-presentation addition, and it deliberately does not alter the machine shape - keeping with RFC 012's rule that grouping and row sugar are text-only and never leak into structured output.

### 3. The list-options model

#### Pipeline order

Every list view runs the same four-stage pipeline over the already-fetched list: fetch, then tag-filter, then sort, then paginate. Fetch is view-specific and may impose a natural order (logbook is stop-time descending, deadlines and upcoming are ascending by their relevant date; RFC 016 gives the order of every view). The tag filter runs first among the shared stages so that the footer's total reflects the filtered set, not the raw fetch. Sorting runs next and only when `--sort` is given; when omitted, the view's natural order is preserved. Pagination runs last, slicing the ordered, filtered list into the requested page. Rendering then prints the page and, in text mode only, the footer. Fixing this order is the design point: filtering before counting keeps the footer honest, and sorting before paginating keeps a page's contents stable under `--page`.

#### Page size: a uniform default of 10, and a self-describing list envelope

The effective page size resolves by precedence, and the precedence is now identical in every output format. `--all` or an explicit `-n <= 0` mean unlimited; an explicit `-n N` (N > 0) sets the page size directly; with neither set, the default is a page of 10 - in `text`, `json`, and `yaml` alike. The earlier design split the default by format, paginating text at 10 while `json`/`yaml` returned the whole list unbounded. That split was a bug: a `--page` flag on a machine-format call was silently ignored, so `--json --page 2` handed back page 1's contents. Uniform pagination fixes it, and `--page`, `--sort`, `--desc`, and `--tag` now behave the same regardless of output format.

A uniform default is only safe for machine consumers because `json` and `yaml` list output is no longer a bare top-level array but a self-describing envelope: `{"items": [...], "total": N, "page": P, "pages": Q}`. `items` is the page slice and always encodes as `[]` when empty, never `null`; `total` is the full count after `--tag` filtering, and `page`/`pages` are 1-based. Truncation is therefore never silent - a consumer reads `total` and `pages` and either walks the pages with `--page N` or asks for everything at once with `--all`/`-n 0`. A `--page` beyond the last one is not an error: `items` is `[]` and the totals still describe the list. This is exactly what makes a bounded default acceptable to an AI agent: a default-sized response describes itself as complete-or-paginated rather than being an array that might have been cut off with no signal.

Unlimited output still fills one envelope with `page: 1`, `pages: 1`. `areas` and `tags` run through the same pipeline and the same envelope as every other list, and so does a multi-match `show` (RFC 016); this RFC first wrapped the three in an envelope with `page`/`pages` fixed at `1`. Areas and tags have no dates or timestamps, so the `date`, `created`, and `modified` keys leave them in their natural order and `title` sorts them; `--tag` filters `areas` by the area's own tags and `tags` by the tag's own title. Detail views (single-item `show`, project detail), write-result objects, and the stderr error object keep their existing bare-object shapes - only list output gained the envelope. For list commands this supersedes RFC 012's original rule that a machine-format list is always a flat top-level array; that RFC's companion rules still hold - grouping and row sugar stay text-only, empty is `[]` and never `null`, and every element carries a `type` discriminator, now nested inside `items`.

#### Footer contract

The footer is text-only and appears only when pagination actually hid something - never for `json`/`yaml`, never for unlimited output, and never when a single page already shows the entire list on page 1. Its exact format is:

`-- <start>-<end> of <total> (page <page>/<pages>)`

followed by ` | next: --page <n>` (the next page number) only when a further page exists, and always closing with ` | all: --all`. Real examples: a middle page reads `-- 1-3 of 10 (page 1/4) | next: --page 2 | all: --all`, and the final page drops the `next:` hint: `-- 10-10 of 10 (page 4/4) | all: --all`. The footer doubles as inline help: it always states how to jump to the next page (when there is one) and how to disable pagination, so a user never has to consult `--help` to page through a long list.

#### Sort keys and the nil-last rule

`--sort` accepts exactly `date`, `created`, `modified`, or `title`, validated when the command line is parsed so a typo fails immediately rather than silently falling back; `--page` is validated the same way and rejects a value below 1. `--desc` reverses the order. The `date` key uses the same relevant-date precedence the row display uses - completed, else canceled, else deadline, else start - and ranks a nil date last in both ascending and descending directions, because a missing date is "no information" rather than "infinitely early" or "infinitely late"; pushing it to the end keeps dated items together at the top regardless of direction. The other three keys are plain reversible comparisons: `created` and `modified` compare timestamps, and `title` compares case-insensitively. The sort is stable, so items equal under the key retain their fetched (natural) order, making `--sort` a refinement of the view rather than a scramble of it.

#### Post-fetch tag filter

`--tag <name>` keeps only items carrying that tag, compared case-insensitively against each item's tag list, and runs in-process after the fetch rather than as a SQL predicate. Filtering post-fetch keeps the shared pipeline uniform across todos, projects, and mixed lists without threading a tag clause through every view's bespoke query, and case-insensitive membership matches how a user thinks about tags ("work" and "Work" are the same tag to them). Because it precedes counting, the footer's total and the page math both operate on the filtered set.

## Implementation Notes

- **Read model.** A template's effective start date is its next occurrence: both the start-date predicate and the selected start date read `rt1_nextInstanceStartDate` for a template row, and the `repeating` expression flags templates in addition to instances. Templates are a scope of the read model, excluded by default and opted into by the Upcoming view (RFC 015, RFC 016). The view never returns null; an empty result is an empty list. This belongs to `core/readmodel` (RFC 018, RFC 020), and the CLI adds nothing to it.
- **CLI layer.** One shared list module holds the machinery. The five flags (`--page`, `--all`, `--sort`, `--desc`, `--tag`) are registered once, as global flags, with `--page` and `--sort` validated at parse time. The tag-filter, sort, and paginate steps run over any kind of item through a small adapter (tags, date, created, modified, title), so lists of todos and projects, of areas, and of tags share one implementation. Rendering has one path per format: `json`/`yaml` through a single envelope writer that forces a non-null `items`, text through the flat rows plus the text-only footer. A row option turns the container segment off, which `anytime` uses. `upcoming` takes its order from the view.
- **Fixture note.** The tracked fixture stores the repeating template's next occurrence as a far-future date (`2040-01-01`), and the tests assert that value under the pinned clock (RFC 020 section 3). This note first explained the choice by an 11-bit year field that could not encode dates beyond 2047; RFC 015 corrected that: the year field is open-ended.
