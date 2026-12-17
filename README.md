# things3

[![CI](https://github.com/moond4rk/things3/actions/workflows/ci.yml/badge.svg)](https://github.com/moond4rk/things3/actions/workflows/ci.yml) [![npm](https://img.shields.io/npm/v/@moond4rk/things3.svg)](https://www.npmjs.com/package/@moond4rk/things3) [![codecov](https://codecov.io/gh/moond4rk/things3/branch/main/graph/badge.svg)](https://codecov.io/gh/moond4rk/things3) [![License](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](https://github.com/moond4rk/things3/blob/main/LICENSE)

[Things 3](https://culturedcode.com/things/) for AI agents, on any platform. things3 gives Claude and other [Model Context Protocol](https://modelcontextprotocol.io) clients tools to read and write a Things account, and gives people the same tools as a command line.

- On a Mac with Things, it reads the app's database and writes through the app's URL scheme, confirming each write in the database.
- Anywhere else, it reads and writes the account through Things Cloud, the app's sync service: from a terminal, or from a Cloudflare Worker that claude.ai and the Claude apps reach over HTTPS.

The Go library and command line, v0.6.0 and earlier, are kept on the [`go`](https://github.com/moonD4rk/things3/tree/go) branch.

## Install

```bash
brew install moond4rk/tap/things3        # Homebrew, on macOS and Linux
npm install --global @moond4rk/things3   # npm, with Node 26 or later
```

`npx -y @moond4rk/things3 <command>` runs it without installing it.

## Use with Claude

### On a Mac with Things

In Claude Desktop, add the server to `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "things3": {
      "command": "things3",
      "args": ["mcp"]
    }
  }
}
```

In Claude Code, `claude mcp add things3 -- things3 mcp`. Without installing, the command is `npx` with the arguments `-y`, `@moond4rk/things3`, and `mcp`.

Reads need only the app's database. Writes go through the Things URL scheme, so Things URLs must be enabled in the app's settings.

| Option | Meaning |
| --- | --- |
| `--read-only` | Register only the read tools (the writes and `open` act on the app, so they are left out) |
| `--max-limit N` | Cap the list page size for the session; 0 keeps the maximum of 100 |
| `--log-level L` | `debug`, `info`, `warn`, or `error`; logs go to standard error |
| `--db PATH` | The Things database, overriding `THINGSDB` and the app's container |
| `--backend local\|cloud` | The backend, overriding `THINGS_BACKEND`; `local` by default |
| `--replica PATH` | The cloud backend's replica file, overriding `THINGS_REPLICA` |

### Anywhere, through Things Cloud

```bash
THINGS_EMAIL=... THINGS_PASSWORD=... THINGS_TIMEZONE=Europe/Berlin things3 mcp --backend cloud
```

`THINGS_WRITES=1` turns the write tools on. The replica is kept in `$XDG_DATA_HOME/things3/replica.sqlite` (by default under `~/.local/share`), readable only by its owner, because it holds the account's tasks and its history key; credentials of another account rebuild it from that account's history, and the app's own database is refused as a replica. On either backend, `THINGS_TIMEZONE` names the zone that decides what today is, and the system's zone does without it.

### On Cloudflare, for claude.ai and phones

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/moonD4rk/things3)

The Worker serves the tools at `/mcp` from a Durable Object that keeps the account's replica, so its clients need no Mac and nothing installed. The button copies this repository to your GitHub account and deploys the Worker to your Cloudflare account. It asks for no secrets: add them afterwards in the dashboard, under the Worker's settings, or with `cf workers secrets update <name>`.

| Secret | Meaning |
| --- | --- |
| `THINGS_EMAIL`, `THINGS_PASSWORD` | The Things Cloud account |
| `THINGS_MCP_TOKEN` | The bearer token clients send, such as the output of `openssl rand -base64 32` |
| `THINGS_TIMEZONE` | The IANA time zone that decides what today is, such as `Europe/Berlin` |
| `THINGS_MCP_READ_TOKEN` | Optional: a second token that gets only the read tools |
| `THINGS_WRITES` | Optional: `1` turns the write tools on; a write becomes part of the account's history and cannot be undone |

The Worker answers nothing until a token is set, and a changed secret can take a few minutes to reach the Durable Object. From a checkout, `pnpm exec cf auth login` and `pnpm exec cf deploy --secrets-file <file>` deploy it with the secrets of a dotenv file kept outside the repository.

Every request must carry `Authorization: Bearer <token>` ([RFC 024](rfcs/024_rfc_authentication_and_deployment.md)). In a Claude custom connector, enter `https://<worker>/mcp` and add the `Authorization` request header with the token as its value; Claude adds the `Bearer` prefix. In Claude Code, `claude mcp add --transport http things3 https://<worker>/mcp --header "Authorization: Bearer <token>"`.

One account fits the Workers free plan ([RFC 019](rfcs/019_rfc_things_cloud_sync_and_replica.md) amendment 3). A real account's first sync of 13,687 commits took 661 ms of CPU in one invocation, and a tool call takes a few milliseconds of CPU and about 250 ms end to end. The daily allowance of rows read binds first: about 900 list calls or 200 searches a day for an account of 5,500 tasks.

## Tools

The MCP tools are those of the Go server, with the same names, parameters, and results: the reads `list_todos`, `list_projects`, `list_areas`, `list_tags`, `search`, and `get`; the writes `add_todo`, `add_project`, `complete`, `schedule`, `move`, and `edit`; and `open`.

| Backend | Reads | Writes | `open` |
| --- | --- | --- | --- |
| `local` | The Things app's database on this Mac, read-only | Through the Things URL scheme, each confirmed in the database | Brings the app forward on the item or list |
| `cloud` | A replica of the account, synced from Things Cloud before every call | With `THINGS_WRITES=1`: commits to Things Cloud, each read back and compared | Returns the `things:///` link, which opens the app on any of the user's devices |

A write that would change nothing is not sent, and its result says so. On the cloud backend, calls answer `execution_failed` until the first sync of an account has finished. Cloud writes take existing tags only (an unknown tag is an error), close a project only once its to-dos are closed, and leave repeating to-dos alone; deleting, trashing, and moving to the Inbox are not offered on either backend.

## Command line

`things3` is also a command line with the commands, flags, text output, and exit codes of the Go version (RFC 012 and RFC 013), on either backend; its parsing, messages, and help follow the conventions of Node command lines (RFC 023).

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

## How it works

- Things Cloud keeps each account as an append-only history of commits. A sync pulls the commits after its cursor and folds them into a SQLite replica whose tables and columns are named and typed like the Things app's own database, so one read model serves the replica and the app's database alike.
- The raw pages are kept beside the replica: a fix to the mapping refolds the history without downloading it again.
- On Cloudflare each account is one Durable Object that owns its replica. The same core runs on Node over `node:sqlite`.
- Reading an account issues only GET requests. A write is one commit to the history, built only from shapes the Things app itself writes, then synced back and compared property by property. Writes are off unless `THINGS_WRITES=1`; they were soaked on a disposable account before the first write to a real one (RFC 021).

## Privacy

- Credentials come from the environment or a secret store, never from files in the repository.
- The history key reads an account's history without a password. It is never logged or stored outside the replica.
- A real account's history is never committed. Tests use synthesized histories and tapes from a disposable account.
- A deployed Worker runs in the deployer's own Cloudflare account: the credentials are its secrets, and the replica stays in its Durable Object.

## Contributing

[CONTRIBUTING.md](CONTRIBUTING.md) covers the development setup, the tests, the protocol tooling, the write soak, and releases. Designs are written as RFCs in [`rfcs/`](rfcs/) before they are built.

## Acknowledgements

The Things Cloud protocol is undocumented. This project builds on the reverse engineering of three MIT-licensed projects: [things-cloud-sdk](https://github.com/arthursoares/things-cloud-sdk), [things-cloud-mcp](https://github.com/mattydsmith/things-cloud-mcp), and [things3-cloud](https://github.com/evanpurkhiser/things3-cloud). The read model of the Go implementation is a port of [things.py](https://github.com/thingsapi/things.py).

things3 is not affiliated with or endorsed by Cultured Code. Things is a trademark of Cultured Code.

## License

[Apache-2.0](LICENSE)
