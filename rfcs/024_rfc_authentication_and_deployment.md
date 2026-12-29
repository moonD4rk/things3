# RFC 024: Authentication and Deployment

Status: In progress Author: @moonD4rk Date: 2026-12-17

## Summary

RFC 018 left two questions to the end: how a client proves it may use a deployment, and how a deployment and the command line reach their users. This RFC answers both. A deployment is the owner's own Worker in the owner's own Cloudflare account, serving one Things account. It is guarded by a bearer token the owner generates, which every client this project targets can send. OAuth 2.1 is added only for clients that cannot send a header, with the owner's sign-in delegated to Cloudflare Access so that the Worker never checks a password of its own. The command line ships as a single executable per platform, through Homebrew and GitHub releases, replacing the Go binary at the switch.

## Design

### 1. What the endpoint guards

- A deployment reads the whole account and, with `THINGS_WRITES=1`, writes to it. A write cannot be undone (RFC 018 section 8), so a leaked credential is a leaked task list and possibly a corrupted one.
- The Things password and the history key never leave the deployment: the password is a Worker secret, the history key lives in the Durable Object's storage, and no tool or route returns either. A credential for the endpoint is therefore worth the task list, never the account.
- One deployment serves one account and one owner (RFC 018). There is no shared, multi-tenant service: it would hold many people's Things passwords, which this project will not do.
- Prompt injection through item content is a separate risk, handled by the clients' approval of write tools and by the tool annotations of RFC 025, not by authentication.

### 2. The bearer token

The Worker as built requires `Authorization: Bearer <THINGS_MCP_TOKEN>` on every route, compares digests in constant time, and serves nothing at all while the secret is unset. That stays, as the default:

- The owner generates the token (32 random bytes, for example `openssl rand -base64 32`) and stores it as a secret of the Worker. Guessing it is infeasible, so no rate limit is needed for it.
- Every client this project targets can send it: Claude's custom connectors send a fixed request header on personal plans (their `static_headers` authentication), and Claude Code and the desktop clients take headers in their MCP configuration.
- A second, optional secret, `THINGS_MCP_READ_TOKEN`, grants the read tools only: the server built for it is the read-only server of the `--read-only` flag, without the writes and `open`. A client the owner trusts less, or one that should never write, gets that token.
- Rotation replaces the secret; clients are updated by hand. A grace period with two accepted tokens is not built until someone needs it.

### 3. OAuth 2.1, for clients that need it

Some clients accept only OAuth. For them the Worker becomes its own authorization server, built on `@cloudflare/workers-oauth-provider` (v1 implements OAuth 2.1 and the MCP authorization specification):

- Discovery: an unauthenticated call answers 401 with `WWW-Authenticate: Bearer resource_metadata="..."`, and the protected resource metadata (RFC 9728) names the MCP URL exactly as the owner enters it. The authorization server metadata (RFC 8414) advertises PKCE with `S256` only.
- Client registration: Client ID Metadata Documents first, the registration Claude prefers, which needs `client_id_metadata_document_supported` and the `none` token endpoint authentication for public clients; dynamic client registration (RFC 7591) as the fallback. Redirect URIs are matched exactly, except that loopback redirects ignore the port, as RFC 8252 requires for clients such as Claude Code.
- Tokens: access tokens live one hour; refresh tokens rotate on every use and an invalid one answers `invalid_grant`. Grants are stored where the library stores them, a KV namespace, and the owner can revoke one client without touching the others.
- Scopes: `things:read` and `things:write`. A token without `things:write` gets the read-only server, as `THINGS_MCP_READ_TOKEN` does, and the consent screen says which of the two a client asks for.
- The owner's sign-in: the library leaves it to the application, and this is where the choice matters. The authorization page sits behind Cloudflare Access, which signs the owner in (a one-time code to the owner's email, or an identity provider), and the Worker verifies the Access token against the team's signing keys before it shows the consent screen. The alternative, a passphrase the Worker checks itself, is rejected: it would add a password the Worker must protect from guessing and phishing, which is exactly the work Access already does.
- OAuth and the bearer token can be configured together; a deployment with neither serves nothing, as today.

OAuth is the second step, not the first: it adds a KV namespace, an Access application, and a consent page, and it is built when the owner uses a client that needs it.

Amended 2026-12-28: this section is replaced by Cloudflare Access's managed OAuth. Access is then the authorization server as well as the sign-in: it answers discovery, registers clients, shows the consent page, and issues the tokens, so the Worker needs neither the provider library nor a KV namespace. What is left to the Worker is one check, in `src/runtime/cloudflare/sign-in.ts`: the assertion Access adds to every request it lets through is signed by the team in `THINGS_ACCESS_TEAM` for the application in `THINGS_ACCESS_AUD`. It grants everything the full token does, since the application's policy already decides who gets in. Scopes are dropped with the authorization server: a client that should only read gets the read token, or a deployment without `THINGS_WRITES`. The bearer tokens stay, because they work without a Zero Trust organization.

### 4. Deploying the Worker

- From a checkout: `pnpm install`, `pnpm exec cf auth login`, then `pnpm exec cf deploy --secrets-file <file>`, where the file is a dotenv file outside the repository with `THINGS_EMAIL`, `THINGS_PASSWORD`, `THINGS_MCP_TOKEN`, and `THINGS_TIMEZONE`, and `THINGS_WRITES=1` for writes. `cloudflare.config.ts` declares no secret, so the repository holds no deployer's setting and a deploy without them succeeds; the Worker checks each one itself. A "Deploy to Cloudflare" button on the repository page replaces these steps: it copies the repository to the deployer's GitHub account and deploys the Worker from there. For a project of `cf` it asks for no secrets, so none is written anywhere but the Worker: the deployer adds them in the dashboard or with `cf workers secrets update`, and the Worker answers nothing until the token is set.
- The Workers free plan is the target, and it serves one account (RFC 019 amendment 3): a real account's first sync of 13,687 commits ran in one Durable Object invocation with 661 ms of CPU, which the plan did not stop, and a tool call costs a few milliseconds. The daily allowances, reset at 00:00 UTC, bind first. A view reads about 5,600 rows of the 5 million a day, so about 900 calls fit, or about 200 searches. The first sync writes about 48,000 of the 100,000 rows, so two rebuilds in a day, for another account or a refold after a mapping fix, use nearly all of it. The paid plan is the fallback if either allowance becomes too tight, or if the plan ever stops a first sync.
- A deploy can reach the Durable Object minutes after the Worker in front of it: in the measurement, the object's requests in the seconds after a deploy still ran the previous version, with the previous account's secrets, and the object ran the new version six minutes later.
- The address is the `workers.dev` one unless the owner adds a custom domain. The spike routes of RFC 019 are removed from the Worker, so a deployment has one route, `/mcp`.
- Writes stay off in the documented setup. The gates of RFC 021 passed on a real account on 2026-12-17; the documentation says how to turn writes on, with `THINGS_WRITES=1`, and what that risks.
- Logs keep the observability setting of today, and the rule that a log line never carries a credential or item content.
- An update is `git pull` and another deploy: a change to the replica's mapping bumps `replicaVersion` and the next sync refolds the stored pages (RFC 019). Removing a deployment deletes its replica, a copy; the account in Things Cloud is untouched.

### 5. Shipping the command line

- The Go version ships one binary per platform through GitHub releases and a Homebrew formula. The TypeScript version ships one npm package, `@moond4rk/things3`, for every platform; `things3` and `things3-mcp` were taken on npm. Node does not strip types from files under `node_modules`, so the package carries the command line bundled into one module, and the MCP SDK stays its one dependency. `node:sqlite` is part of Node, so no native addon is needed.
- `npx -y @moond4rk/things3 <command>` runs it without installing it, and MCP clients take the same command.
- The Homebrew formula installs the same package with Homebrew's Node and generates the shell completions with `things3 completion`. It keeps its name, so `brew upgrade` moves an installation of the Go version to the TypeScript one at the switch (RFC 018 section 6).
- A release also carries the shell completion scripts.
- Amended 2026-12-17: the first design built a single executable with Node's single executable application support, for macOS and Linux on arm64 and x64, and left npm for later. The npm package replaces it: an executable embeds Node, about 100 MB for each platform, needs four builds and signing on macOS, and serves neither Windows nor `npx`.

## Implementation Notes

- Order: the read token and the removal of the spike routes first, since both are small and needed before any deployment; then the deployment documentation and a measured full sync of a real account; then the npm package and the release workflow, first used at the switch; OAuth last, when a client needs it.
- Progress (2026-12-17): the bearer token and the deployment are built, and a real account was measured on the free plan (RFC 019 amendment 3). A claude.ai custom connector that sends the token in its `Authorization` request header connected and listed the tools, so Claude's clients need no OAuth. The read token and the removal of the spike routes followed the same day, and so did the npm package, the release workflow with the Homebrew formula, and the deploy button. What remains is the switch with its first release; OAuth waits for a client that needs it.
- Tooling (2026-12-17): the Worker is deployed with `cf`, Cloudflare's command line, and bundled by Vite with the Cloudflare Vite plugin. `cloudflare.config.ts` replaced `wrangler.jsonc`; the Durable Object is an export with SQLite storage, reached through `ctx.exports`. `THINGS_TIMEZONE` became a secret: `cf` has no `keep_vars`, and the configuration holds no deployer's setting.
- Facts about clients and libraries that this RFC relies on (Claude's header and OAuth support, the provider library's support for Client ID Metadata Documents) are checked against their documentation when each step is built, and this RFC is amended where they differ.
- As built (2026-12-17): the Worker passes the caller's access to the Durable Object in the `things3-access` header, overwriting any value the caller sent, and the object serves the read-only server unless the header grants full access. A read token equal to the full one grants only the reads.
- Release (2026-12-17): the Release workflow, run by hand with a version, publishes the package to npm as a trusted publisher, which adds provenance, and writes the formula to `moonD4rk/homebrew-tap` through the GitHub contents API. CI installs the packed package and runs it on every pull request.
- Release, amended 2026-12-18: npm accepts a trusted publisher only for a package that exists, and the publisher must publish within two days of being set up, so a placeholder is published by hand once. The workflow publishes to npm before it tags, skips every step an earlier run finished, and takes the formula's checksum from the package npm serves, so a release that failed is run again as it is. Before publishing it installs the formula from the packed package with Homebrew, and a dry run stops there.
- Released (2026-12-18): `v1.0.0` is the first release of the npm package and of the formula built from it. npm served the package five minutes after `npm publish` returned, so the formula step, which waited one minute, failed and passed when the run was repeated; it now waits for the registry to list the version before it asks for the package.
- Deploy button (2026-12-17): checked against Cloudflare's documentation, not yet clicked. The button accepts a project of `cf` (a `cloudflare.config.ts`, `cf` among the dependencies, and no Wrangler file), and Workers Builds selects Node from `.node-version` and pnpm from `packageManager`. The deployment names the Worker `things3`, so an owner who tries it on the account that already serves one must choose another name. Amended 2026-12-18: the configuration first declared four secrets, and `cf` 1.1 refuses the first deploy of a Worker that lacks a declared secret, which the button cannot supply. The secrets are now undeclared: `cf` keeps a Worker's secrets across deploys and takes any name from `--secrets-file`.
- Access (2026-12-28): the sign-in of the amended section 3 is built. `jose` checks the assertion; it is bundled into the Worker only, so the npm package keeps the MCP SDK as its one dependency.
- Tests: the Worker's authentication is tested in the workers project, as the bearer token is today: missing, wrong, read-only, and full tokens, and the read-only server's tool list.
