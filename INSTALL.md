# Installing things3: a guide for AI agents

You are installing things3 for the user you work with. It gives you their Things 3 to-dos as MCP tools and as a command line. Follow the steps in order, and run each command yourself.

## 1. Choose the path

- **A Mac that runs the Things app**: continue with step 2. Nothing needs a password.
- **Another computer** (Linux, Windows, a server): continue with step 2, on the cloud backend. It needs the user's Things Cloud account in the environment variables `THINGS_EMAIL` and `THINGS_PASSWORD`. Ask the user to set them in their shell profile themselves. Never ask for the password in the conversation, and never write it into a file.
- **claude.ai or a phone**: there is nothing to install on this machine. Send the user to the "From anywhere, on Cloudflare" section of <https://github.com/moonD4rk/things3#readme>, which they follow in a browser.

## 2. Install the command

Run `things3 setup --help`. If it prints the help of `setup`, skip to step 3. Otherwise install things3, or upgrade a version that is too old to have `setup`:

```bash
brew install moond4rk/tap/things3        # macOS or Linux with Homebrew; brew upgrade moond4rk/tap/things3 to upgrade
npm install --global @moond4rk/things3   # anywhere with Node 26 or later; installs the latest version
```

## 3. Set up the agents

```bash
things3 setup --dry-run   # shows what would change
things3 setup             # on the cloud backend: things3 setup --backend cloud
```

It registers the MCP server and installs a skill in Claude Code and Claude Desktop, whichever it finds, and can be run again at any time.

- If it reports a part as `skipped`, the user already has their own `things3` entry there. Show them the line and ask before you rerun with `--force`.
- If it finds no agent, or you are another client, register the command `things3 mcp` as a stdio MCP server in your own configuration, or run `things3 guide` and use the command line directly.
- Add `--read-only` if the user wants you to read their to-dos but not change them.

## 4. Check it

```bash
things3 setup status
things3 today --limit 3
```

The second command prints up to three to-dos from Today. On the cloud backend add `--backend cloud`; the first run downloads the account's history and can take a few seconds.

## 5. Tell the user

- They must restart the agent before it loads the server and the skill.
- On a Mac, writing needs Things URLs turned on in the Things app's settings. Reading works without it.
- On the cloud backend, writing needs `THINGS_WRITES=1` in the environment, and a write becomes part of the account's history.
- `things3 setup remove` undoes the setup.
