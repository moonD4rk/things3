# things3

[![CI](https://github.com/moond4rk/things3/actions/workflows/ci.yml/badge.svg)](https://github.com/moond4rk/things3/actions/workflows/ci.yml) [![codecov](https://codecov.io/gh/moond4rk/things3/branch/main/graph/badge.svg)](https://codecov.io/gh/moond4rk/things3) [![License](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](https://github.com/moond4rk/things3/blob/main/LICENSE)

[Things 3](https://culturedcode.com/things/) for AI agents, on any platform: a TypeScript service that reads and writes a Things account through Things Cloud, with a local backend for Macs that run the app.

> **This branch is a rewrite in progress.** The released Go library, CLI, and MCP server (v0.6.0 and earlier) live on `main`. RFC 018 describes the rewrite; RFC 019 to RFC 022 describe its phases.

## Status

| Phase | RFC | State |
| --- | --- | --- |
| Things Cloud sync and replica | 019 | Implemented, feasibility spike underway |
| Read model and tools on the replica | 020 | Planned |
| Writes through Things Cloud | 021 | Planned |
| Local backend: app database and URL scheme | 022 | Planned |

## How it works

- Things Cloud keeps each account as an append-only history of commits. A sync pulls the commits after its cursor and folds them into a SQLite replica whose tables and columns are named and typed like the Things app's own database, so one read model serves the replica and the app's database alike.
- The raw pages are kept beside the replica: a fix to the mapping refolds the history without downloading it again.
- On Cloudflare each account is one Durable Object that owns its replica. The same core runs on Node over `node:sqlite`.
- Reading an account issues only GET requests. Writes to Things Cloud wait for the gates of RFC 021.

## Development

Requires Node 26 and pnpm (the version is pinned in `package.json`).

```bash
pnpm install
pnpm run check     # type check (Node and Workers), lint, format check, tests
pnpm test          # Vitest: the node and workers projects
pnpm run coverage  # node project with V8 coverage
pnpm run build     # bundle the Worker without deploying it
```

The toolchain: TypeScript 7, Oxlint with type-aware rules, Oxfmt, Vitest 5 with the Cloudflare Vitest plugin, and Wrangler 4. Node runs the sources directly, so scripts need no build step.

| Path | Contents |
| --- | --- |
| `src/core/` | Platform-free code: protocol client, codecs, replica schema, fold, and sync |
| `src/runtime/node/` | `node:sqlite` adapter and logger |
| `src/runtime/cloudflare/` | The Durable Object and the Worker |
| `scripts/spike.ts` | The feasibility spike of RFC 019 |
| `testdata/main.sqlite` | A Things app database, the reference for the replica schema |
| `testdata/tapes/` | Recorded Things Cloud responses from a disposable account, with secrets scrubbed |

### Feasibility spike

```bash
THINGS_EMAIL=... THINGS_PASSWORD=... pnpm spike sync /tmp/replica.sqlite --latency 5
pnpm spike histogram /tmp/replica.sqlite
pnpm spike compare /tmp/replica.sqlite /tmp/things-copy.sqlite
```

`sync` measures a full sync and the latency of no-change syncs, `histogram` counts the entity kinds and property keys in the history, and `compare` lists per-column differences against a copy of the app's database on a Mac signed in to the same account. The spike sends only GET requests. Its replica holds the account's data: keep it outside the repository.

## Privacy

- Credentials come from the environment or a secret store, never from files in the repository.
- The history key reads an account's history without a password. It is never logged or stored outside the replica.
- A real account's history is never committed. Tests use synthesized histories and tapes from a disposable account.

## Acknowledgements

The Things Cloud protocol is undocumented. This project builds on the reverse engineering of three MIT-licensed projects: [things-cloud-sdk](https://github.com/arthursoares/things-cloud-sdk), [things-cloud-mcp](https://github.com/mattydsmith/things-cloud-mcp), and [things3-cloud](https://github.com/evanpurkhiser/things3-cloud). The read model of the Go implementation is a port of [things.py](https://github.com/thingsapi/things.py).

things3 is not affiliated with or endorsed by Cultured Code. Things is a trademark of Cultured Code.

## License

[Apache-2.0](LICENSE)
