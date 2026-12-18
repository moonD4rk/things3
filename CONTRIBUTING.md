# Contributing

## Development

Requires Node 26 and pnpm (the version is pinned in `package.json`).

```bash
pnpm install
pnpm run check     # type check (Node and Workers), lint, format check, tests
pnpm test          # Vitest: the node and workers projects
pnpm run coverage  # node project with V8 coverage
pnpm run build     # bundle the Worker with Vite into .cloudflare/output
pnpm run bundle    # bundle the command line into dist/things3.js, as npm pack does
pnpm run dev       # serve the Worker locally
pnpm things3 mcp   # serve the tools over stdio from this Mac's Things database
pnpm things3 today # any command of the command line, from the sources
```

The toolchain: TypeScript 7, Oxlint with type-aware rules, Oxfmt, Vite 8 with the Cloudflare Vite plugin, Vitest 5 with the Cloudflare Vitest plugin, and `cf`, which reads `cloudflare.config.ts`, builds and deploys the Worker, and generates its types. Node runs the sources directly, so scripts need no build step. CI runs the tests, the Worker build, and an install of the packed npm package on Linux, macOS, and Windows.

| Path | Contents |
| --- | --- |
| `src/core/` | Platform-free code: protocol client, codecs, replica schema, fold, sync, read model, resolution, changes, the two write renderers (URL scheme and Things Cloud commits), and the MCP tools |
| `src/runtime/node/` | The `things3` command and its command line (`cli/`), database discovery, URL execution, and the `node:sqlite` adapter |
| `src/runtime/cloudflare/` | The Durable Object and the Worker |
| `scripts/bundle.ts` | Bundles the command line for the npm package, leaving the MCP SDK a dependency |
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

## Design

Significant changes start as an RFC in [`rfcs/`](rfcs/), with a summary, the design, and implementation notes that record what was built. [RFC 018](rfcs/018_rfc_typescript_rewrite_local_and_cloud.md) describes the TypeScript version and RFC 019 to RFC 025 its parts; RFC 001 to RFC 017 describe the Go version. [RFC 001](rfcs/001_rfc_project_overview.md) indexes them all.

## Releasing

The Release workflow, run by hand with a version such as `v1.0.0`:

1. refuses a commit whose CI did not pass, and a version already tagged on another commit;
2. writes the version into `package.json` and `src/core/version.ts`, which keep `0.0.0` in the sources;
3. packs the npm package, installs it, and checks the version it reports;
4. installs the Homebrew formula from the packed package and runs its test;
5. publishes the package to npm as a trusted publisher, which adds provenance, tags the commit, and creates the GitHub release with the completion scripts;
6. points the Homebrew formula in [moonD4rk/homebrew-tap](https://github.com/moonD4rk/homebrew-tap) at the published package, with the checksum of what npm serves.

With `dry_run` it stops after step 4 and publishes nothing; `gh workflow run release.yml --ref <branch> -f version=v1.0.0 -f dry_run=true` tries a branch before it is merged. Steps 5 and 6 skip what an earlier run finished, so a release that failed halfway is run again with the same version on the same commit.

A version with a suffix, such as `v1.0.0-rc.1`, is published under the npm tag `next`, marked a prerelease, and leaves the formula alone.

Once, before the first release: npm accepts a trusted publisher only for a package that exists. Publish a placeholder by hand from a checkout (`npm publish`, which publishes the sources' `0.0.0`), then name this repository and `release.yml` as the trusted publisher on the package's page on npmjs.com, allowing `npm publish`, and run the workflow within two days: a publisher that has not published by then expires.
