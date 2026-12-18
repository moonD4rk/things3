# RFC 011: CLI Redesign - Task-Oriented Command Surface

Status: Superseded by RFC 012 Author: @moond4rk Date: 2026-07-02 Supersedes: RFC 010 Revised: 2026-12-16 (TypeScript rewrite, RFC 018)

## Summary

RFC 011 proposed turning the read-only, API-mirroring CLI of RFC 010 into a task-oriented command surface: views as top-level commands, one resolver that accepts titles and UUID prefixes so that nobody has to handle a full UUID, and write commands that fuse the database with the URL scheme as resolve, execute, verify. RFC 012 records the design as built and supersedes this proposal.

## What Survives

- The four command groups: Views (`today`, `inbox`, `upcoming`, `anytime`, `someday`, `logbook`, `deadlines`, `trash`), Collections (`projects`, `areas`, `tags`), Lookup (`show`, `search`), and Actions (`add`, `add project`, `done`, `cancel`, `edit`, `move`, `open`).
- The four-tier resolver (exact UUID, UUID prefix, exact title, title substring; the first tier with a hit wins), shared by lookups, write targets, and destination flags, so that every short UUID the CLI prints is a valid input.
- Writes as resolve, execute, verify: a created item reports its real UUID, and a send that could not be confirmed in time is still a success.
- The script contract: exit codes (0 success, 1 error or no match, 2 ambiguous write target), empty collections as `[]`, `--db` over `THINGSDB` over auto-discovery, and a strict `<when>` parser.
- The scope cuts inherited from the URL scheme (no delete, no repeating-task management), the rule that internal concepts never appear in help or output, and command tests against the fixture database that assert stdout, stderr, and exit code.

## What Was Replaced

- `edit --when` and `move --to inbox|today|anytime|someday`: RFC 012 split time from space, so `schedule <query> <when>` owns scheduling and `move` takes only a project or an area.
- The single `-o, --output text|json|yaml` flag: RFC 012 shipped it and later replaced it with the `--text`, `-j, --json`, and `-y, --yaml` switches.
- A UUID prefix of any length: RFC 012 requires at least four characters, and ranks todos before projects after open before closed.
- Writes with no way to preview or skip confirmation: RFC 012 added `--dry-run` and `--no-verify`.
- The list of library prerequisites and the phasing plan: RFC 012 records them as completed work.

The full original text is in the repository history before the TypeScript rewrite.
