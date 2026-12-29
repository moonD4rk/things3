# things3

> [!IMPORTANT]
>
> **This project is no longer updated, and the repository is archived.**
>
> Things 3.26 comes with official MCP servers from Cultured Code, the makers of Things. Please use them instead: [Using AI Apps with Things](https://culturedcode.com/things/support/articles/8842121/) explains the setup, and [Hi There MCP](https://culturedcode.com/things/blog/2026/12/hi-there-mcp/) introduces them.
>
> The last release, v1.0.0, stays on npm and Homebrew and gets no further fixes. Its cloud backend speaks the undocumented sync protocol of Things Cloud, which a later version of Things may break. The rest of this page is kept for reference.

[![CI](https://github.com/moond4rk/things3/actions/workflows/ci.yml/badge.svg)](https://github.com/moond4rk/things3/actions/workflows/ci.yml) [![npm](https://img.shields.io/npm/v/@moond4rk/things3.svg)](https://www.npmjs.com/package/@moond4rk/things3) [![codecov](https://codecov.io/gh/moond4rk/things3/branch/main/graph/badge.svg)](https://codecov.io/gh/moond4rk/things3) [![License](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](https://github.com/moond4rk/things3/blob/main/LICENSE)

[Things 3](https://culturedcode.com/things/) for AI agents, on any platform. things3 gives Claude and other [Model Context Protocol](https://modelcontextprotocol.io) clients thirteen tools to read and change a Things account, and gives people the same tools as a command line. It runs on a Mac beside the app, or deploys to a Cloudflare Worker that an assistant reaches from anywhere, with no Mac involved.

With it, an assistant can answer and act on requests such as:

- What is on my Today list, and which deadlines fall this week?
- Add "Book flights" to the Trip project for tomorrow, with a deadline on Friday.
- Find the to-do about the dentist and mark it done.

## Choose a setup

| Where the assistant runs | Setup | What it reaches |
| --- | --- | --- |
| On a Mac that runs Things: Claude Desktop, Claude Code | [Local](#on-a-mac-with-things) | The app's database and its URL scheme, with no account password and no network |
| On a computer without Things: Linux, Windows, a server | [Things Cloud](#anywhere-through-things-cloud) | The account, through the app's sync service |
| In claude.ai or the Claude apps on a phone | [Cloudflare Worker](#on-cloudflare-for-claudeai-and-phones) | The same account, from a Worker in your own Cloudflare account |

## Install

```bash
brew install moond4rk/tap/things3        # Homebrew, on macOS and Linux
npm install --global @moond4rk/things3   # npm, with Node 26 or later
```

`npx -y @moond4rk/things3 <command>` runs it without installing it. The Cloudflare setup installs nothing on your machine.

## Use with Claude

### On a Mac with Things

1. Add the server to the client. In Claude Code:

   ```bash
   claude mcp add things3 -- things3 mcp
   ```

   In Claude Desktop, in `claude_desktop_config.json`:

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

   Without installing, the command is `npx` and the arguments are `-y`, `@moond4rk/things3`, and `mcp`.

2. To let it write, turn on Things URLs in the app's settings. Reads need only the app's database.

`things3 mcp` takes these options:

| Option | Meaning |
| --- | --- |
| `--read-only` | Register only the read tools (the writes and `open` act on the app, so they are left out) |
| `--max-limit N` | Cap the list page size for the session; 0 keeps the maximum of 100 |
| `--log-level L` | `debug`, `info`, `warn`, or `error`; logs go to standard error |
| `--db PATH` | The Things database, overriding `THINGSDB` and the app's container |
| `--backend local\|cloud` | The backend, overriding `THINGS_BACKEND`; `local` by default |
| `--replica PATH` | The cloud backend's replica file, overriding `THINGS_REPLICA` |

### Anywhere, through Things Cloud

The account must have Things Cloud turned on in the app. Give the server the account in its environment:

```bash
export THINGS_EMAIL=... THINGS_PASSWORD=... THINGS_TIMEZONE=Europe/Berlin
things3 mcp --backend cloud
```

In an MCP client's configuration, add `--backend` and `cloud` to the arguments, and the variables to the server's `env`.

| Variable | Meaning |
| --- | --- |
| `THINGS_EMAIL`, `THINGS_PASSWORD` | The Things Cloud account |
| `THINGS_TIMEZONE` | The IANA time zone that decides what today is, on either backend; the system's zone by default |
| `THINGS_WRITES` | `1` turns the write tools on. A write becomes part of the account's history and cannot be undone |
| `THINGS_BACKEND` | `cloud`, in place of `--backend cloud` |
| `THINGS_REPLICA` | The replica file; `$XDG_DATA_HOME/things3/replica.sqlite` by default, under `~/.local/share` |

The replica is a local copy of the account that each call brings up to date before it answers. It holds the account's tasks and its history key, so the file is created readable only by its owner; on Windows, where file modes do not apply, it relies on the permissions of the home directory. Credentials of another account rebuild it from that account's history, and the app's own database is refused as a replica.

### On Cloudflare, for claude.ai and phones

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/moonD4rk/things3)

The Worker serves the tools at `/mcp` from a Durable Object that keeps the account's replica, so its clients need no Mac and nothing installed.

1. **Deploy.** The button copies this repository to your GitHub account and deploys the Worker to your Cloudflare account. It asks for no secrets, and the Worker answers nothing until a token or a sign-in is set up.
2. **Add the secrets**, in the dashboard under the Worker's settings or with `cf workers secrets update <name>`. A changed secret can take a few minutes to reach the Durable Object.

   | Secret | Meaning |
   | --- | --- |
   | `THINGS_EMAIL`, `THINGS_PASSWORD` | The Things Cloud account |
   | `THINGS_MCP_TOKEN` | The bearer token clients send, such as the output of `openssl rand -base64 32` |
   | `THINGS_TIMEZONE` | The IANA time zone that decides what today is, such as `Europe/Berlin` |
   | `THINGS_MCP_READ_TOKEN` | Optional: a second token that gets only the read tools |
   | `THINGS_ACCESS_TEAM`, `THINGS_ACCESS_AUD` | Optional: sign in with Cloudflare Access instead of a token, as described below |
   | `THINGS_WRITES` | Optional: `1` turns the write tools on; a write becomes part of the account's history and cannot be undone |

3. **Connect a client.** Every request must carry `Authorization: Bearer <token>` ([RFC 024](rfcs/024_rfc_authentication_and_deployment.md)).
   - In a Claude custom connector, enter `https://<worker>/mcp` and add the `Authorization` request header with the token as its value; Claude adds the `Bearer` prefix.
   - In Claude Code, `claude mcp add --transport http things3 https://<worker>/mcp --header "Authorization: Bearer <token>"`.

**Signing in instead of sending a token.** [Cloudflare Access](https://developers.cloudflare.com/cloudflare-one/access-controls/) can stand in front of the Worker and sign you in with GitHub, Google, or a code by email. An app that speaks OAuth, such as Claude on the web or a phone, then asks you to sign in and needs no header.

1. Give the Worker a custom domain, and create a self-hosted Access application for that hostname with a policy that allows only you.
2. Turn on Managed OAuth for the application, with dynamic client registration and `https://claude.ai/api/mcp/auth_callback` among the allowed redirect URIs.
3. Set `THINGS_ACCESS_TEAM` to the team domain, such as `https://team.cloudflareaccess.com`, and `THINGS_ACCESS_AUD` to the application's AUD tag.
4. Enter `https://<hostname>/mcp` in the app. Whoever the policy lets in gets what `THINGS_MCP_TOKEN` grants.

The Worker checks Access's signature on every request. Disable its `workers.dev` address, or keep a token set for it: Access does not cover that address.

From a checkout, `pnpm exec cf auth login` and `pnpm exec cf deploy --secrets-file <file>` deploy the Worker with the secrets of a dotenv file kept outside the repository.

One account fits the Workers free plan ([RFC 019](rfcs/019_rfc_things_cloud_sync_and_replica.md) amendment 3). A real account's first sync of 13,687 commits took 661 ms of CPU in one invocation, and a tool call takes a few milliseconds of CPU and about 250 ms end to end. The daily allowance of rows read binds first: about 900 list calls or 200 searches a day for an account of 5,500 tasks.

## Tools

| Tool | What it does |
| --- | --- |
| `list_todos` | Lists a sidebar view as the app shows it: `inbox`, `today`, `upcoming`, `anytime`, `someday`, `logbook`, `deadlines`, or `trash`, narrowed by project, area, or tag |
| `list_projects` | Lists projects, by area, tag, or status |
| `list_areas`, `list_tags` | List every area and every tag |
| `search` | Searches the text of to-dos and projects |
| `get` | Returns one to-do or project in full: its notes and checklist, and a project's to-dos and headings |
| `add_todo` | Creates a to-do with notes, a day, a deadline, a reminder, tags, and a checklist, in a project or area or under a heading |
| `add_project` | Creates a project, with its first to-dos if given |
| `complete` | Completes, cancels, or reopens a to-do or project |
| `schedule` | Sets the day: `today`, `tomorrow`, `evening`, `anytime`, `someday`, or a date, with a reminder if given |
| `move` | Moves a to-do to a project or area, or a project to an area |
| `edit` | Changes the title, notes, deadline, tags, checklist, or reminder |
| `open` | Shows an item, a list, or a search in the Things app |

Wherever a tool takes an item, it accepts a UUID, a UUID prefix of four or more characters, an exact title, or part of a title; a title that names several items answers with the candidates. Lists are paged and report `total` and `pages`.

The backend decides how each tool works:

| Backend | Reads | Writes | `open` |
| --- | --- | --- | --- |
| `local` | The Things app's database on this Mac, read-only | Through the Things URL scheme, each confirmed in the database | Brings the app forward on the item or list |
| `cloud` | A replica of the account, synced from Things Cloud before every call | With `THINGS_WRITES=1`: commits to Things Cloud, each read back and compared | Returns the `things:///` link, which opens the app on any of the user's devices |

What the tools do not do:

- Neither backend deletes, trashes, or moves an item to the Inbox, and neither changes a trashed item or a repeating to-do.
- A checklist can be replaced or added to, but its items cannot be checked off one by one.
- A write that would change nothing is not sent, and its result says so.
- Cloud writes take existing tags only, where the app ignores an unknown tag, and close a project only once its to-dos are closed.
- On the cloud backend, calls answer `execution_failed` until the first sync of an account has finished.

## Command line

The same reads and writes are commands named after the app's sidebar and its verbs, on either backend.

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

- **Output**: text by default. `--json` and `--yaml` print an envelope of `items`, `total`, `page`, and `pages`, with items shaped as the MCP tools report them.
- **Lists** take `--limit`/`-n` (10 by default), `--page`, `--all`, `--sort`, `--desc`, and `--tag`.
- **Writes** take `--dry-run`, which prints the `things:///` link or the Things Cloud commit without sending it and needs no `THINGS_WRITES`, and `--no-verify`, which sends without reading the change back.
- **Every command** takes `--backend`, `--db`, and `--replica`, and reads the same environment as `mcp`.
- **Exit codes**: an ambiguous query exits 2 and lists its candidates; any other failure exits 1.

`things3 <command> --help` lists a command's options and examples. The Homebrew formula installs the shell completions; elsewhere, `things3 completion zsh` prints the script.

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

## The Go version

Versions up to v0.6.0 were a Go library, command line, and MCP server for the Mac. That code is kept on the [`go`](https://github.com/moonD4rk/things3/tree/go) branch.

- The MCP tools kept their names, parameters, and results, so a client set up for the Go server works unchanged.
- The command line kept its commands, flags, output, and exit codes; the `version` command became the `--version` flag.
- A Go program that imports the library must pin it with `go get github.com/moond4rk/things3@v0.6.0`: `@latest` now names a version without Go code.

## Contributing

[CONTRIBUTING.md](CONTRIBUTING.md) covers the development setup, the tests, the protocol tooling, the write soak, and releases. Designs are written as RFCs in [`rfcs/`](rfcs/) before they are built.

## Acknowledgements

The Things Cloud protocol is undocumented. This project builds on the reverse engineering of three MIT-licensed projects: [things-cloud-sdk](https://github.com/arthursoares/things-cloud-sdk), [things-cloud-mcp](https://github.com/mattydsmith/things-cloud-mcp), and [things3-cloud](https://github.com/evanpurkhiser/things3-cloud). The read model began as a port of [things.py](https://github.com/thingsapi/things.py).

things3 is not affiliated with or endorsed by Cultured Code. Things is a trademark of Cultured Code.

## License

[Apache-2.0](LICENSE)
