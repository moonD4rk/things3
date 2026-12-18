# RFC 018: TypeScript Rewrite with a Local and a Cloud Backend

Status: Implemented Author: @moonD4rk Date: 2026-12-16

## Summary

Everything in this repository needs a Mac with Things installed: reads open the app's SQLite database and writes shell out to the URL scheme. An assistant running in a cloud agent, on a phone, or on a server cannot use any of it. This RFC rewrites the project in TypeScript around two interchangeable backends. The **local** backend is what exists today: the Mac database and the URL scheme. The **cloud** backend is new: it speaks the Things Cloud sync protocol directly and keeps a replica of the account in SQLite, so it needs no Mac. Both sit under one read model and one set of MCP tools. The cloud backend's first runtime is a Cloudflare Worker with a SQLite-backed Durable Object; the local backend runs on Node on macOS. The work happens on the `ts` branch and replaces `main` when it reaches parity. RFC 019 specifies cloud sync and the replica, RFC 020 the read model and read tools, RFC 021 cloud writes, RFC 022 the local backend.

## Design

### 1. Goals and non-goals

Goals:

- **Cloud: no Mac at runtime.** The cloud backend needs only network access to Things Cloud, and any MCP client can reach it over Streamable HTTP.
- **Local: nothing is lost.** Everything the Go version does on a Mac keeps working: no account password, no network, writes through the official URL scheme.
- **One read model, one tool surface.** A tool behaves the same on both backends wherever both can do the thing asked.
- The views keep meaning what the app means (RFC 016). That is the part of this project other Things Cloud tools do not have, and the design is built around keeping it.
- One deployment serves one Things account.
- The core has no dependency on a platform, so a runtime is an adapter, not a port.

Not in the first version:

- Hosting several accounts in one deployment.
- Timer-based polling of Things Cloud (RFC 019 explains why it is not needed).
- Authentication of the HTTP endpoint and deployment packaging. Both are decided last, in their own RFC, once the service works locally.
- A TypeScript library API. The Go query builders were a public API; whether the rewrite exposes one is decided after the tools work.

### 2. Why this shape

| Option | Verdict |
| --- | --- |
| Keep Go, expose the Mac through a tunnel | Works, but the Mac stays a requirement. Rejected as the end state. |
| Keep Go, run it in Cloudflare Containers | Runs unchanged, but the disk is ephemeral, a cold start takes seconds, and it needs the paid plan. |
| Go compiled to WebAssembly in a Worker | Blocked: the read model needs cgo SQLite and a database file, and a Worker has neither. |
| Rust in a Worker | Supported by Cloudflare, but the MCP SDK, the OAuth provider, and the storage bindings are TypeScript-first, so each would need glue. |
| Go for local, TypeScript for cloud | Two implementations of the same views and rules, drifting apart. Rejected in favor of one codebase. |
| TypeScript for both | Chosen. Persistent SQLite, alarms, and an MCP handler are native to Workers, the free plan can host the cloud backend, and Node runs the local one. |

The language was never the real obstacle. In a Worker, any implementation must replace the database file with Durable Object storage and the URL scheme with the cloud protocol. Once both are replaced, TypeScript is the path with the least friction, and it runs the local backend as well.

### 3. Backends

|  | Local | Cloud |
| --- | --- | --- |
| Reads from | the Things app's database, opened read-only | a replica folded from Things Cloud history |
| Freshness | always current, the app writes it | incremental sync before a read |
| Writes through | the URL scheme | history commits |
| Write confirmed by | polling the database | reading the commit back |
| Limits | those of the URL scheme | recurrence stays read-only |
| Needs | macOS with Things installed | the Things Cloud account's credentials |
| Runtimes | Node on macOS | Cloudflare Worker, Node |

The two meet at one contract. A backend provides a `SqlDatabase` holding the Things schema, a step that makes it current before a read, a way to carry out a change, a way to open an item, and a list of what it can do. The read model, target resolution, the edit and schedule rules, and the tools are written once against that contract.

This works because of one decision in RFC 019: the replica uses the table and column names of the app's own database. The read model therefore runs the same SQL against the Mac database and against the replica, and the local backend's read side costs almost nothing beyond opening the file.

### 4. Layers

```
src/
  core/                 no platform imports
    readmodel/          filters, views, SQL                             (RFC 020)
    resolve/            target resolution                               (RFC 020)
    change/             edit and schedule rules                         (RFC 021, 022)
    tools/              MCP tool definitions                            (RFC 020, 021, 022)
    cloud/              protocol client, wire types, identifiers        (RFC 019, 021)
    sync/               cursor, folding history into the replica        (RFC 019)
    replica/            schema, codecs for dates, notes, repeat rules   (RFC 019)
    scheme/             URL building and execution                      (RFC 022)
    verify/             polling confirmation of URL-scheme writes       (RFC 022)
  runtime/
    cloudflare/         Worker entry, Durable Object       cloud backend
    node/               stdio and HTTP servers             both backends
```

The core depends on things it is handed, never on a platform:

| Dependency | Contract | Cloudflare | Node |
| --- | --- | --- | --- |
| `SqlDatabase` | synchronous `exec` and `transaction` | Durable Object `ctx.storage.sql` | a SQLite driver over a file |
| `Clock` | the current instant and the account's time zone | `Date.now()` plus configuration | the system clock and zone |
| `fetch` | standard Fetch API | built in | built in |
| `run` | start a process (local backend only) | not available | `child_process` |

The Durable Object's SQL interface is synchronous, and so are the Node SQLite drivers, which is why one synchronous contract fits both.

On Cloudflare, one named Durable Object instance is the account. It owns the replica and the sync cursor. A Durable Object runs one event at a time, so a sync and a write can never interleave; this replaces the mutex the Go MCP server holds around writes. The Worker entry is stateless: it builds the MCP server per request with `createMcpHandler` from the Agents SDK, and each tool calls a method on the Durable Object. Tool definitions are written against the official MCP TypeScript SDK (`@modelcontextprotocol/server`), so the Node runtime serves the same definitions over stdio and over that SDK's HTTP transport.

### 5. What carries over from the Go implementation

| Go | TypeScript | Notes |
| --- | --- | --- |
| `internal/database` (filters, views, SQL) | `core/readmodel` | Same SQL on both backends. |
| `internal/database/date.go`, `recurrence.go` | `core/replica` codecs | Same packed formats; the repeat rule is read from a property list locally and from JSON in the replica. |
| Query builders (`Todos()`, `Projects()`, ...) | not ported for now | They were the Go library's public API (section 1). |
| `internal/scheme` | `core/scheme` | The local backend's write path. |
| `internal/verify` | `core/verify` | Local backend only; the cloud backend confirms by read-back. |
| `internal/resolve`, `internal/change` | `core/resolve`, `core/change` | Rules ported unchanged; `change` now describes a change that either backend renders. |
| `internal/mcpserver` | `core/tools` | Same thirteen tools, parameters, envelope, and error contract. |
| `cmd/things3` (Cobra CLI) | ported in phase 4 | RFC 012 and 013 remain its specification. It runs on either backend. |
| `testdata/` fixture | kept | The same database file drives the TypeScript tests, with golden outputs generated by the Go implementation (RFC 020, 022). |
| RFC 009, 012 to 017 | kept as the behavioral specification |  |

### 6. Repository transition

- `ts` is a long-lived integration branch. TypeScript lives at the repository root from the first commit and the Go sources are removed on that branch; `testdata/` and `rfcs/` stay.
- Pull requests target `ts`. `main` keeps the Go version and continues to take fixes until the switch.
- Before the Go sources leave the branch, generators in the Go test suite write the golden files (RFC 020, 022). They are generated once and committed.
- The switch: cut a final Go release, preserve the Go code on a `go` branch, then land the work on `main` as one stack of pull requests, the plan from `ts` at the bottom and the parts above it, each squashed into one commit: `main` takes only linear history, and each phase keeps its commit. No force push to `main` and no default-branch change are needed. Amended 2026-12-18: the first plan squashed the parts into `ts` and rebased `ts` onto `main`, which GitHub's stacked pull requests do without the second step.
- The switch waits until the local backend matches the Go version in full, the MCP server and the CLI alike, because after it there is no Go release line to fall back on.
- After the switch every release is cut from the TypeScript version. A consequence to state in the final Go release notes: once a TypeScript release is tagged `vX.Y.Z`, `go get github.com/moond4rk/things3@latest` resolves to a commit without Go code, so users of the Go library must pin the last Go version.
- The Homebrew formula moves to the npm package at the switch (RFC 024 section 5), and the repository name is settled then, not before.

### 7. Phases

Four pull requests on top of `ts`, each usable on its own:

1. **Cloud sync and replica** (RFC 019). Protocol client, history folding, the replica, and the feasibility spike that gates the cloud backend. Read-only against Things Cloud.
2. **Read model and read tools on both backends** (RFC 020, 022). The six read tools and `open` at parity with the Go server, proven by golden files. The local backend is usable from here on.
3. **Writes on both backends** (RFC 021, 022). The six write tools as URL-scheme calls locally and as history commits in the cloud, the latter behind a switch that is off by default.
4. **CLI.** The commands of RFC 012 and 013 as a thin layer over the same core, on either backend. With it the local feature set of the Go version is complete.

Authentication and deployment, and a review of the tool surface, follow in later RFCs.

### 8. Risks

These concern the cloud backend. The local backend carries the risks the Go version already has and no new ones.

- **The protocol is unofficial.** Things Cloud has no published API; everything known about it comes from reverse engineering by other projects. It can change without notice. RFC 019 records every observed shape as a fixture so a change is detected by tests rather than by users.
- **A bad write cannot be undone.** History is append-only and synced to every device. Other projects report that a malformed item crashed the Mac app on sync and that a poisoned history could only be abandoned. RFC 021 restricts writes to a closed set of shapes captured from the native app and requires a soak test on a disposable account first.
- **The protocol evolves.** Entity kinds carry a version (`Task6`, then `Task7` with Things 3.23). Readers must accept every version; writers must refuse a schema they have not been validated against.
- **Authentication is the account password.** There is no scoped token. The password lives only in the runtime's secret store, and the HTTP endpoint must be authenticated before any deployment is reachable from the internet.

The project is not affiliated with Cultured Code, and the documentation says so wherever it describes the cloud backend.

## Implementation Notes

- Toolchain: Node and pnpm, TypeScript in strict mode, and `cf`, Cloudflare's command line, with Vite and the Cloudflare Vite plugin; they replaced `wrangler` on 2026-12-17 (RFC 024). Local development of the cloud backend runs entirely in `workerd`; no Cloudflare account is needed until deployment.
- Tests: plain Vitest for `core`, Cloudflare's Vitest integration for the Durable Object. Core tests never touch the network or the Things app; protocol tests replay recorded responses and URL-scheme tests record the command instead of running it. CI runs both on Linux, macOS, and Windows.
- Runtime dependencies stay minimal. As built there is one, the MCP TypeScript SDK (`@modelcontextprotocol/server`): its `createMcpHandler` serves the Durable Object's endpoint, so the Agents SDK was not needed, and the tools write their JSON Schemas with typed builders of their own, so no schema library was needed either.
- Configuration: `THINGS_BACKEND` (`local` or `cloud`); for the cloud backend `THINGS_EMAIL`, `THINGS_PASSWORD`, `THINGS_TIMEZONE`, and `THINGS_WRITES` (off by default). Credentials are read from the runtime's secret store and never written to the replica or to logs. As built, Node also reads `THINGS_REPLICA`, the replica's path, and the Worker requires `THINGS_MCP_TOKEN` (RFC 024).
- As built: the Worker checks the bearer token and forwards `/mcp` to the account's Durable Object, reached through `ctx.exports`, which builds the server and serves the tools itself (RFC 020, 024). URL-scheme confirmation lives in `scheme/`, so there is no `verify/`, and `commit/` renders cloud writes (RFC 021); `CLAUDE.md` keeps the current map of the code.
- Progress (2026-12-17): phases 1 to 4 are built (RFC 019 to 023), the cloud writes passed every gate of RFC 021, and a deployment serves a real account on the Workers free plan (RFC 019 amendment 3). The npm package and its release workflow are built (RFC 024). `v0.6.0` is the final Go release, since `main` took no change after it. The stack merged on 2026-12-18 and `v1.0.0`, the first TypeScript release, was published the same day; the tool surface review (RFC 025) is designed but not built.
- `CLAUDE.md` and `README.md` on `ts` are rewritten for the TypeScript project in the first pull request. House rules are unchanged: English only, no emoji, no local machine paths.
- Reference implementations for the cloud protocol, all MIT licensed and credited where code or findings are reused: `arthursoares/things-cloud-sdk` (Go), `mattydsmith/things-cloud-mcp` (Go), `evanpurkhiser/things3-cloud` (Rust).
