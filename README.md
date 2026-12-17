# things3

[![CI](https://github.com/moond4rk/things3/actions/workflows/ci.yml/badge.svg)](https://github.com/moond4rk/things3/actions/workflows/ci.yml) [![codecov](https://codecov.io/gh/moond4rk/things3/branch/main/graph/badge.svg)](https://codecov.io/gh/moond4rk/things3) [![License](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](https://github.com/moond4rk/things3/blob/main/LICENSE)

[Things 3](https://culturedcode.com/things/) for AI agents, on any platform: a TypeScript service that reads and writes a Things account through Things Cloud, with a local backend for Macs that run the app.

> **This branch is a rewrite in progress.** The released Go library, CLI, and MCP server (v0.6.0 and earlier) live on `main`. RFC 018 describes the rewrite; RFC 019 to RFC 023 describe its phases.

## Status

| Phase | RFC | State |
| --- | --- | --- |
| Things Cloud sync and replica | 019 | Implemented; checked against a test account and a real one |
| Read model and tools on the replica | 020 | Implemented: the read tools on both backends |
| Writes through Things Cloud | 021 | Implemented behind `THINGS_WRITES`; every gate passed, the real account included |
| Local backend: app database and URL scheme | 022 | Implemented: reads, writes, and `open` |
| CLI on both backends | 023 | Implemented: the Go CLI's commands, flags, and output |
| Authentication and deployment | 024 | Draft |
| Tool surface review | 025 | Draft |

## How it works

- Things Cloud keeps each account as an append-only history of commits. A sync pulls the commits after its cursor and folds them into a SQLite replica whose tables and columns are named and typed like the Things app's own database, so one read model serves the replica and the app's database alike.
- The raw pages are kept beside the replica: a fix to the mapping refolds the history without downloading it again.
- On Cloudflare each account is one Durable Object that owns its replica. The same core runs on Node over `node:sqlite`.
- Reading an account issues only GET requests. A write is one commit to the history, built only from shapes the Things app itself writes, then synced back and compared property by property. Writes are off unless `THINGS_WRITES=1`; they were soaked on a disposable account before the first write to a real one (RFC 021).

## Use

The MCP tools are those of the Go server, with the same names, parameters, and results: the reads `list_todos`, `list_projects`, `list_areas`, `list_tags`, `search`, and `get`; the writes `add_todo`, `add_project`, `complete`, `schedule`, `move`, and `edit`; and `open`.

| Backend | Reads | Writes | `open` |
| --- | --- | --- | --- |
| `local` | The Things app's database on this Mac, read-only | Through the Things URL scheme, each confirmed in the database | Brings the app forward on the item or list |
| `cloud` | A replica of the account, synced from Things Cloud before every call | With `THINGS_WRITES=1`: commits to Things Cloud, each read back and compared | Returns the `things:///` link, which opens the app on any of the user's devices |

A write that would change nothing is not sent, and its result says so. On the cloud backend, calls answer `execution_failed` until the first sync of an account has finished. Cloud writes take existing tags only (an unknown tag is an error), close a project only once its to-dos are closed, and leave repeating to-dos alone; deleting, trashing, and moving to the Inbox are not offered on either backend.

### On a Mac with Things

```json
{
  "command": "node",
  "args": ["/path/to/things3/src/runtime/node/main.ts", "mcp"]
}
```

| Option | Meaning |
| --- | --- |
| `--read-only` | Register only the read tools (the writes and `open` act on the app, so they are left out) |
| `--max-limit N` | Cap the list page size for the session; 0 keeps the maximum of 100 |
| `--log-level L` | `debug`, `info`, `warn`, or `error`; logs go to standard error |
| `--db PATH` | The Things database, overriding `THINGSDB` and the app's container |
| `--backend local\|cloud` | The backend, overriding `THINGS_BACKEND`; `local` by default |
| `--replica PATH` | The cloud backend's replica file, overriding `THINGS_REPLICA` |

### Anywhere with Node

```bash
THINGS_EMAIL=... THINGS_PASSWORD=... THINGS_TIMEZONE=Europe/Berlin \
  node src/runtime/node/main.ts mcp --backend cloud
```

`THINGS_WRITES=1` turns the write tools on. The replica is kept in `$XDG_DATA_HOME/things3/replica.sqlite` (by default under `~/.local/share`), readable only by its owner, because it holds the account's tasks and its history key; credentials of another account rebuild it from that account's history, and the app's own database is refused as a replica. On either backend, `THINGS_TIMEZONE` names the zone that decides what today is, and the system's zone does without it.

### On the command line

`things3` is also a command line with the commands, flags, text output, and exit codes of the Go version (RFC 012 and RFC 013), on either backend; its parsing, messages, and help follow the conventions of Node command lines (RFC 023). From a checkout, `pnpm things3 <command>` runs it.

```bash
things3 today                                   # the Today list, This Evening last
things3 upcoming --days 7 --json                # the next week as JSON
things3 show "Plan trip"                        # an item by UUID, prefix, or title
things3 add "Buy milk" --when today --tags Errand
things3 schedule "Buy milk" tomorrow --dry-run  # print what would be sent, send nothing
things3 --backend cloud inbox                   # the same commands through Things Cloud
```

| Group | Commands |
| --- | --- |
| Views | `today`, `inbox`, `upcoming`, `anytime`, `someday`, `logbook`, `deadlines`, `trash` |
| Collections | `projects`, `areas`, `tags` |
| Lookup | `show`, `search` |
| Actions | `add`, `add project`, `done`, `cancel`, `schedule`, `move`, `edit`, `open` |
| Other | `mcp`, `completion bash\|zsh\|fish`, `help`, and the `--version` flag |

Lists take `--json` or `--yaml` (an `items`, `total`, `page`, `pages` envelope, items shaped as the MCP tools report them), `--limit`/`-n` (10 by default), `--page`, `--all`, `--sort`, `--desc`, and `--tag`. Writes take `--dry-run`, which prints the `things:///` link or the Things Cloud commit without sending it and needs no `THINGS_WRITES`, and `--no-verify`, which sends without reading the change back. Every command takes `--backend`, `--db`, and `--replica`, and reads the same environment, as `mcp` does. An ambiguous query exits 2 and lists its candidates; any other failure exits 1.

### On Cloudflare

The Worker serves the tools at `/mcp` from the account's Durable Object. `cloudflare.config.ts` declares it for `cf`, Cloudflare's command line, with four required secrets: `THINGS_EMAIL`, `THINGS_PASSWORD`, `THINGS_MCP_TOKEN`, and `THINGS_TIMEZONE`. The optional secret `THINGS_WRITES=1` turns the write tools on; a write becomes part of the account's history and cannot be undone. The optional secret `THINGS_MCP_READ_TOKEN` is a second token that gets only the read tools. The repository holds no deployer's setting: the secrets go up with a deploy from a dotenv file kept outside it.

```bash
pnpm exec cf auth login
pnpm exec cf deploy --secrets-file <file>
```

One account fits the Workers free plan (RFC 019 amendment 3). A real account's first sync of 13,687 commits took 661 ms of CPU in one invocation, and a tool call takes a few milliseconds of CPU and about 250 ms end to end. The daily allowance of rows read binds first: about 900 list calls or 200 searches a day for an account of 5,500 tasks. A changed secret can take a few minutes after a deploy to reach the Durable Object.

Every request must carry `Authorization: Bearer <token>` with `THINGS_MCP_TOKEN`, or `THINGS_MCP_READ_TOKEN` for a client that should only read (RFC 024), and the Worker serves nothing while neither is set. In a Claude custom connector, add the `Authorization` request header with the token as its value, and Claude adds the `Bearer` prefix; in Claude Code, `claude mcp add --transport http things3 https://<worker>/mcp --header "Authorization: Bearer <token>"`.

## Development

Requires Node 26 and pnpm (the version is pinned in `package.json`).

```bash
pnpm install
pnpm run check     # type check (Node and Workers), lint, format check, tests
pnpm test          # Vitest: the node and workers projects
pnpm run coverage  # node project with V8 coverage
pnpm run build     # bundle the Worker with Vite into .cloudflare/output
pnpm run dev       # serve the Worker locally
pnpm things3 mcp   # serve the tools over stdio from this Mac's Things database
```

The toolchain: TypeScript 7, Oxlint with type-aware rules, Oxfmt, Vite 8 with the Cloudflare Vite plugin, Vitest 5 with the Cloudflare Vitest plugin, and `cf`, which reads `cloudflare.config.ts`, builds and deploys the Worker, and generates its types. Node runs the sources directly, so scripts need no build step.

| Path | Contents |
| --- | --- |
| `src/core/` | Platform-free code: protocol client, codecs, replica schema, fold, sync, read model, resolution, changes, the two write renderers (URL scheme and Things Cloud commits), and the MCP tools |
| `src/runtime/node/` | The `things3` command and its command line (`cli/`), database discovery, URL execution, and the `node:sqlite` adapter |
| `src/runtime/cloudflare/` | The Durable Object and the Worker |
| `scripts/protocol.ts` | Protocol tooling, grown from the RFC 019 spike: a GET-only sync into a replica, key counts, a comparison with the app's database, and the scrubbed tapes the tests replay |
| `scripts/soak.ts` | The write soak of RFC 021, for a disposable account only |
| `testdata/main.sqlite` | A Things app database, the reference for the replica schema |
| `testdata/tapes/` | Recorded Things Cloud responses from a disposable account, with secrets scrubbed |
| `testdata/golden/` | Answers of the Go server over the fixture, less its `things3: ` error prefix, which the TypeScript tools must reproduce exactly |

### Protocol tooling

```bash
THINGS_EMAIL=... THINGS_PASSWORD=... pnpm protocol sync /tmp/replica.sqlite --latency 5
pnpm protocol histogram /tmp/replica.sqlite
pnpm protocol compare /tmp/replica.sqlite /tmp/things-copy.sqlite
pnpm protocol tapes /tmp/replica.sqlite testdata/tapes
```

`sync` measures a full sync and the latency of no-change syncs, `histogram` counts the entity kinds and property keys in the history, `compare` lists per-column differences against a copy of the app's database on a Mac signed in to the same account, and `tapes` writes the scrubbed responses the tests replay, from a disposable account only. A new cloud write needs a capture made this way (RFC 021). The tooling sends only GET requests. Its replica holds the account's data: keep it outside the repository.

### Write soak

```bash
THINGS_EMAIL=... THINGS_PASSWORD=... pnpm soak --rounds 3
```

The soak writes to Things Cloud, so it runs only against a disposable account: it refuses an account without an area titled `things3 soak` and writes only inside that area. It performs every write the tools offer and stops at the first one that does not verify; then the Things app, signed in to the same account, must show what it printed, also after a quit and relaunch.

## Privacy

- Credentials come from the environment or a secret store, never from files in the repository.
- The history key reads an account's history without a password. It is never logged or stored outside the replica.
- A real account's history is never committed. Tests use synthesized histories and tapes from a disposable account.

## Acknowledgements

The Things Cloud protocol is undocumented. This project builds on the reverse engineering of three MIT-licensed projects: [things-cloud-sdk](https://github.com/arthursoares/things-cloud-sdk), [things-cloud-mcp](https://github.com/mattydsmith/things-cloud-mcp), and [things3-cloud](https://github.com/evanpurkhiser/things3-cloud). The read model of the Go implementation is a port of [things.py](https://github.com/thingsapi/things.py).

things3 is not affiliated with or endorsed by Cultured Code. Things is a trademark of Cultured Code.

## License

[Apache-2.0](LICENSE)
