# CLAUDE.md

Guidance for Claude Code when working in this repository.

## What This Is

**things3** is Things 3 for AI agents on any platform, written in TypeScript (RFC 018). A Cloudflare Worker reads and writes an account through Things Cloud, the app's sync service, and a local backend keeps every Mac feature of the Go implementation it replaces (app database reads, URL-scheme writes, `open`, the CLI). The Go library, CLI, and MCP server (v0.6.0) are kept on the `go` branch.

Each phase is an RFC: cloud sync and replica (RFC 019), read model and tools on the replica (RFC 020), cloud writes (RFC 021, every gate passed), local backend (RFC 022), and the CLI (RFC 023) are implemented. Authentication and deployment (RFC 024) are built except OAuth, which waits for a client that needs it: the Worker and its full and read-only bearer tokens are measured on the free plan, and the Release workflow publishes the npm package `@moond4rk/things3` and the Homebrew formula. `things3 setup` and `things3 guide` install it into the agents on a machine (RFC 026). The tool surface review (RFC 025) is a draft.

The single most important architectural fact: **the replica is the app's database**. A sync folds the account's Things Cloud history into SQLite tables named and typed like the app's own (`TMTask`, `TMChecklistItem`, `TMArea`, `TMTag`, `TMTaskTag`, `TMAreaTag`), so one read model serves the cloud replica and the app's database alike.

## Commands

```bash
pnpm install
pnpm run check           # type check (Node and Workers), lint, format check, tests
pnpm test                # Vitest: the node and workers projects
pnpm run lint            # Oxlint with type-aware rules
pnpm run format          # Oxfmt
pnpm run build           # bundle the Worker with Vite (cf build)
pnpm run bundle          # bundle the command line into dist/things3.js for npm
pnpm run dev             # serve the Worker locally (cf dev)
pnpm protocol <command>  # replica sync, key counts, app comparison, test tapes
pnpm soak                # the RFC 021 write soak; writes, so a disposable account only
pnpm things3 mcp         # the stdio MCP server over this Mac's Things database
pnpm things3 today       # the command line; --backend cloud reaches Things Cloud instead
```

## Architecture

- `src/core/` imports nothing platform-specific, and the linter enforces it: no `node:*`, no `cloudflare:*`, no `process` or `Buffer`. Runtimes inject `SqlDatabase` (synchronous `exec` and `transaction`), `Clock`, `Fetch`, and `Logger`.
- `src/runtime/node/` adapts `node:sqlite`. `src/runtime/cloudflare/` holds the Durable Object, one per account and owner of its replica, and the Worker.
- `cloudflare.config.ts` declares the Worker for `cf`: the `ThingsAccount` Durable Object, an export with SQLite storage that the Worker reaches through `ctx.exports`, not an `env` binding, and no secret. Vite bundles the Worker, so its tsconfig resolves modules as a bundler does. `cf workers types` (run by `typecheck`) writes `Env` and the runtime types to `.cloudflare/types`; `env.d.ts` declares the secrets, every one optional.
- `src/core/cloud/`: the Things Cloud protocol client and wire parsers. The client identity headers live in `identity.ts`, so a change is one edit.
- `src/core/replica/`: the schema (DDL mirrors the app's tables, types, and indexes), the mapping from wire keys to columns, and the codecs.
- `src/core/sync/`: `foldPage` collapses a page of commits in memory and writes each row once. `syncReplica` stores the raw page, folds it, and advances the cursor in one transaction, so an interrupted sync resumes after the last whole page.
- `src/core/readmodel/`: the read model: filters to SQL, the eight views of RFC 016, and repeat rules. `src/core/resolve/` resolves ids and titles, and refuses trashed items and repeating series as write targets.
- `src/core/change/`: a write in terms no backend owns (`NewTodo`, `Schedule`, `Edit`, ...), its parsers and rules, and the checks that a change would leave an item as it is. Each backend's `Writer` renders it.
- `src/core/scheme/`: the local renderer. `write.ts` builds `things:///` URLs, `confirm.ts` polls the database for the result, and `SchemeWriter` sends one write at a time.
- `src/core/commit/`: the cloud renderer (RFC 021). `shapes.ts` builds the only payloads ever sent, each tested against the app's own commits in `testdata/tapes/`; `render.ts` turns a change into one commit; `CloudWriter` commits on top of the replica's head, retries a conflict once after a sync, and verifies by syncing back and comparing each property (`compare.ts`).
- `src/core/cloud-backend.ts`: `CloudBackend` serves the tools from the replica, syncs before every tool call, and gets a writer only with `THINGS_WRITES=1`.
- `src/core/tools/`: the MCP server. `createServer` takes a `Backend` (`local` or `cloud`), registers the reads, and the writes and `open` unless read-only, with the JSON Schemas the goldens pin, and generates the instructions from the backend. The schema builders of `schemas.ts` carry types, so each tool's input type is inferred from its schema and its handler's result is checked against its output schema. Handlers throw, and `toolError` gives each error its code in one place.
- `src/runtime/node/main.ts` is the `things3` command; the Durable Object serves the same server through the SDK's `createMcpHandler`.
- `src/runtime/node/cli/`: the command line of RFC 023 over `node:util` `parseArgs`. Each command declares its flags as a record keyed by name, and `command()` types its run by them. Reads (`reads.ts`) call the read model's views, writes (`writes.ts`) run the write tools' actions (`addTodoAction`, ...), and `--dry-run` and `--no-verify` set the writer's mode (`preview`, `send`, or `verify`). `setup.ts` installs the MCP server and a skill into the agents it finds (RFC 026), reaching the machine only through `Host` (`host.ts`); `guide.ts` generates the guide the skill sends an agent to; `src/runtime/node/launcher.ts` works out the words that start this things3 again.

Facts that are easy to get wrong:

- Days pack as `year<<16 | month<<12 | day<<7`; the wire sends Unix seconds at midnight UTC. 0001-01-01 means unset and 4001-01-01 means decided per occurrence. Reminder times pack as `hour<<26 | minute<<20`; the wire sends seconds after midnight (`ato`).
- Status 0/2/3 = incomplete/canceled/completed; start 0/1/2 = inbox/anytime/someday; `startBucket` 1 is This Evening. A todo scheduled for a later day has start 2 and a start date.
- Notes arrive as full text (`t: 1`) or as patches at UTF-8 byte offsets (`t: 2`), each checked with CRC-32. A patch that does not apply keeps the stored text and records a `sync_issues` row. The app stores an empty note as `''`, not NULL.
- The app stores a repeat rule as an XML property list; the replica stores the wire's JSON. Decoders take the parsed object.
- No wire key carries a series' next start day: the app keeps it in the template's `tir`, and the replica derives `rt1_nextInstanceStartDate` from it as a generated column, NULL while the series is paused (`icp`), as the app clears it.
- The Worker tells the Durable Object what a token grants in the `things3-access` header, overwriting the caller's; the object serves only the reads unless it says `full`.
- The sources keep version `0.0.0`: the Release workflow writes the release's version into `package.json` and `src/core/version.ts`, and `main.test.ts` checks that the two agree.
- A deploy can reach the Durable Object minutes after the Worker in front of it: until then the object runs the previous version with its secrets.
- Durable Object SQL bills every row a statement scans, `COUNT(*)` included, against the free plan's 5 million rows read a day: most views scan `TMTask` once.
- `cf` refuses the first deploy of a Worker without every secret its configuration declares, which the Deploy button cannot supply: secrets are declared in `env.d.ts` alone, as optional, and checked with `nonEmpty`.
- Raw pages are kept in `raw_pages`: a mapping fix bumps `replicaVersion`, and the next sync refolds without downloading.
- Nothing migrates the sync tables: `ensureReplicaSchema` compares each with its `CREATE` statement and empties a replica whose tables differ, so editing one costs every deployment a full download.
- A modify of a row the replica does not have is recorded, never turned into a create.
- Identifiers are 16 random bytes in Bitcoin Base58 (21 or 22 characters); old histories also carry UUID-shaped ones.
- The CI job names are required status checks of a Terraform-managed ruleset: rename them only together with it.
- Durable Object SQL caps a `LIKE` pattern at 50 bytes and a statement at 100 bound parameters: the read model matches with `instr(lower(...))` and chunks tag lookups. Values are always bound.
- An instant's day comes from `Calendar` in the account's zone, never from SQLite's `localtime`, which is UTC in a Worker.
- A replica belongs to one account: `sync_state` keeps a digest of the email, never the email. A sync under another email first asks Things Cloud for that account's history key, even inside the freshness window, and rebuilds the replica when the key differs, since the history key alone reads and writes a history.
- Two syncs of one replica must never overlap, or a page is folded twice: every caller goes through `coalesceRuns`, which also makes a caller that arrives mid-sync wait for a sync that starts after it, so it sees what it expects.
- A cloud write never assembles properties freely: a new key or entity kind needs a native capture, a builder, a shape test, and a soak step. A new identifier is validated as canonical Base58 before it is sent, since a malformed one poisons the history for every client.
- A commit answered with a server error, or not at all, may have been applied: the writer syncs and looks for it, and only a client error settles a refusal. A retry of a create that landed makes a second item.
- A cloud commit is checked again right before it is sent, after a conflict too: the target and every object it points at must still be live, and each modify keeps only the properties the replica does not already hold.
- A write that would provably change nothing is not sent (RFC 022 section 3). The checks answer "unchanged" only when sure: a false "changed" costs one ignored write, a false "unchanged" drops one.
- `setup` never replaces an entry named `things3` that does not run a things3's `mcp` command, nor a skill without its marker: only `--force` does. It changes Claude Code's settings only through `claude mcp`, and never writes a credential.
- The URL scheme's limits (title and note lengths, separators in tags and checklists, a reminder needing a day) are the local renderer's, raised as `InputError` when the URL is built, after the lookups of a call.

## Privacy and the Test Account

- Never log, print, or commit credentials, the account email, or the history key, which reads a history without a password.
- A real account's history is private data and is never committed. Tests use synthesized histories (`src/core/testing/fake-cloud.ts`) and scrubbed tapes from a disposable test account (`testdata/tapes/`, refreshed with `pnpm protocol tapes`).
- A real account is written only when its owner asks, with `THINGS_WRITES=1`; the gates of RFC 021 passed on 2026-12-17. `pnpm soak` writes, so it is run by hand against the disposable account only.

## Development Workflow

1. **Design first**: significant changes start as an RFC in `rfcs/NNN_snake_case_title.md` (header: Status/Author/Date; sections: Summary, Design, Implementation Notes). RFC 018 to RFC 026 specify the rewrite and what followed it; RFC 001 to RFC 017 describe the Go implementation.
2. **Verify** with `pnpm run check` before finishing.
3. **Sync docs**: `README.md` must match implemented behavior.

House rules for every artifact: English only, no emoji, no local machine paths. Backward compatibility is a non-goal - remove or redesign, never deprecate.

Code style: strict TypeScript (`exactOptionalPropertyTypes`, `noUncheckedIndexedAccess`, erasable syntax only, so Node runs the sources directly). No type assertions, which the linter rejects, and no `as const`: narrow with guards such as `isRecord`, or annotate the binding. Every exported identifier gets a TSDoc comment that says what it is or does without repeating its name, such as `/** Brings the replica toward the head of the history. */`, and an error class says when it is thrown.

## Testing

- Vitest runs two projects: `node` (the core and the Node runtime) and `workers` (the Durable Object inside workerd, through `@cloudflare/vitest-plugin`).
- fast-check property tests cover the codecs, identifiers, notes, and the sync loop under injected faults: an interrupted sync must end equal to a clean one.
- `testdata/main.sqlite` is a real Things database. The replica schema is checked against it column by column.
- `testdata/golden/` holds the Go server's answers over the fixture, generated by the Go tests on the `go` branch and since edited only to drop the `things3: ` prefix of error messages; the tools must reproduce them exactly. `rejected_` cases compare only `isError`, since the SDKs word schema errors differently.
- Each view test names the RFC 016 rule it protects; cases the fixture lacks run on a changed copy (`fixtureCopy`).
- Tests never reach Things Cloud or any other host: the workers project answers escaping requests with status 599. Only the protocol tooling, the soak, and the cloud backend reach Things Cloud, run by hand with credentials from the environment.

## Reference

- Things Cloud protocol references (MIT): https://github.com/arthursoares/things-cloud-sdk, https://github.com/mattydsmith/things-cloud-mcp, https://github.com/evanpurkhiser/things3-cloud
- Python origin of the read model: https://github.com/thingsapi/things.py
