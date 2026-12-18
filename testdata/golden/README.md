# Golden files

The Go MCP server's answers to a fixed set of tool calls over `testdata/main.sqlite`. The TypeScript rewrite on the `ts` branch replays the same calls against the same fixture and must give the same answers (RFC 020 and RFC 022 there).

## Layout

- `<tool>/<case>.json` is one call: `tool`, `arguments`, `result`, and `urls`. `result` is the tool's structured output. When the MCP SDK rejected the arguments before the tool ran, `is_error` is true and `result` is the SDK's message. `urls` lists the `things:///` URLs the call sent, in order.
- `meta.json` holds the clock: every call ran at `now` in `time_zone`. The zone is not UTC so that the fixture's two completions around midnight UTC tell a zone-aware port from one that is not (`list_todos/logbook_days_288`).
- `server.json` and `server_read_only.json` hold the tool list and the instructions as a client receives them, with and without the write tools.

Case names starting with `error_` fail inside the envelope (`success` is false). Names starting with `rejected_` are refused by the SDK.

## Replaying

- Writes never reach Things. URLs are recorded instead of sent, and confirmation gives up at once, so a write that was sent reports `verified: false` with a message from that test setup. Compare `urls` and failures, not that message.
- No case passes `today` or `tomorrow` to a write: the Go URL builders resolve them from the system clock, so the files would change every day. The generator fails if a URL carries the current date without the arguments asking for it.
- The SDK messages of `rejected_` cases come from the Go SDK. Another SDK words them differently, so only `is_error` carries over.

## Regenerating

On `main`, in `cmd/things3`:

```bash
go test ./internal/mcpserver -run '^TestGolden$' -update
```

Without `-update` the test fails when an answer drifts from its file or a file has no case. The whole package runs in the zone of `meta.json`, whatever the machine's zone.

Four files carry one edit by hand, since the TypeScript tools no longer start an error message with `things3: `: `add_project/error_when`, `add_todo/error_tag_comma`, `add_todo/error_when`, and `schedule/error_when`. A regenerated file drops that prefix the same way.
