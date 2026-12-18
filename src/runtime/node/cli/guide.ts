import { defaultPageSize } from "./list.ts";
import { flagList, flagRows, groups } from "./parse.ts";
import type { Command, Flags } from "./parse.ts";

/** The text by which setup recognizes a skill file as one it wrote. */
export const stubMarker = "things3-stub:";

/** The skill setup installs: it sends an agent to the guide of the installed things3. */
export function skillStub(program: string): string {
  return `---
name: things3
description: Read and change the user's Things 3 to-dos, projects, areas, and tags with the things3 command line. Use it when the user asks what is on a list such as Today, Inbox, or Upcoming, or wants a to-do or project found, added, completed, scheduled, moved, or edited.
metadata:
  ${stubMarker} "1"
---
<!-- Installed by "things3 setup". Remove it with "things3 setup remove". -->

Run \`${program} guide\` and follow the guide it prints. The guide comes from the installed things3, so it describes the commands of that version.

If the command fails, start with \`${program} --help\` and \`${program} <command> --help\`.
`;
}

/** Writes the guide an agent reads before it uses the command line: the rules, then every command of root. */
export function agentGuide<Call>(
  root: Command<Call>,
  globals: Flags,
  program: string,
  version: string,
): string {
  const commands = root.subcommands ?? [];
  const sections = [
    `# things3 ${version}`,
    [
      "things3 reads and changes the user's Things 3: to-dos, projects, areas, and tags.",
      ...(program === root.name ? [] : [`Here \`${root.name}\` stands for \`${program}\`.`]),
    ].join(" "),
    "If this session has the things3 MCP tools, such as `list_todos` and `add_todo`, use those: they do the same work. The command line below is for a session without them.",
    "## Rules",
    [
      "- Add `--json` to read a result. A list is an envelope of `items`, `total`, `page`, and `pages`.",
      "- Name an item by its UUID, a UUID prefix of four or more characters, its exact title, or part of its title. Exit code 2 means that several items match: the candidates are printed, so repeat the command with one of their UUIDs. Any other failure exits 1.",
      `- A list shows ${defaultPageSize} items. Ask for more with \`--limit\`, \`--page\`, or \`--all\`, and read \`total\` when only the count matters.`,
      "- Dates are `YYYY-MM-DD` and times are `HH:MM`.",
      "- A write reports whether it was verified. `--dry-run` prints what would be sent and sends nothing.",
      "- No command deletes or trashes an item, moves one to the Inbox, checks off a single checklist item, or changes a trashed item or a repeating to-do.",
      "- On a Mac the commands use the Things app. With `--backend cloud` or `THINGS_BACKEND=cloud` they use Things Cloud, which reads `THINGS_EMAIL` and `THINGS_PASSWORD` from the environment and writes only with `THINGS_WRITES=1`. Have the user set these: never ask for the password in the conversation.",
    ].join("\n"),
    "## Commands",
    ...groups
      .filter((group) => group !== "Agents")
      .flatMap((group) => {
        const members = commands.filter((command) => command.group === group);
        return members.length === 0
          ? []
          : [`${group}:\n\n${members.map((member) => entry(root.name, member)).join("\n\n")}`];
      }),
    `## Options of every command\n\n${flagRows(flagList(globals)).join("\n")}`,
    `Run \`${root.name} <command> --help\` for the examples of a command.`,
  ];
  return `${sections.join("\n\n")}\n`;
}

function entry<Call>(prefix: string, command: Command<Call>): string {
  const lines = [`${prefix} ${command.use}`, `    ${command.summary}`];
  for (const row of flagRows(flagList(command.flags))) lines.push(`  ${row}`);
  const nested = (command.subcommands ?? []).map((sub) => entry(`${prefix} ${command.name}`, sub));
  return [lines.join("\n"), ...nested].join("\n\n");
}
