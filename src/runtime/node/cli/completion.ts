import { flagList } from "./parse.ts";
import type { Command, Flags, NamedFlag } from "./parse.ts";

/** A shell that completion scripts can be generated for. */
export type Shell = "bash" | "zsh" | "fish";

/** The shells completion supports. */
export const shells: readonly Shell[] = ["bash", "zsh", "fish"];

/** Generates a completion script for the commands and flags of root. */
export function completionScript<Call>(shell: Shell, root: Command<Call>, globals: Flags): string {
  if (shell === "fish") return fish(root, flagList(globals));
  const script = bash(root, flagList(globals));
  return shell === "bash"
    ? script
    : `#compdef things3\nautoload -U +X bashcompinit && bashcompinit\n${script}`;
}

interface Entry<Call> {
  readonly path: string;
  readonly command: Command<Call>;
}

function entries<Call>(root: Command<Call>): Entry<Call>[] {
  const found: Entry<Call>[] = [];
  for (const command of root.subcommands ?? []) {
    found.push({ path: command.name, command });
    for (const sub of command.subcommands ?? []) {
      found.push({ path: `${command.name} ${sub.name}`, command: sub });
    }
  }
  return found;
}

function flagWords(flags: readonly NamedFlag[]): string {
  return flags
    .flatMap((flag) => [`--${flag.name}`, ...(flag.short === undefined ? [] : [`-${flag.short}`])])
    .join(" ");
}

function valueCase(flag: NamedFlag): string | undefined {
  const words = flagWords([flag]).replaceAll(" ", "|");
  if (flag.completes === "path") {
    return `    ${words}) type compopt >/dev/null 2>&1 && compopt -o filenames 2>/dev/null; COMPREPLY=($(compgen -f -- "$cur")); return ;;`;
  }
  if (flag.completes !== undefined) {
    return `    ${words}) COMPREPLY=($(compgen -W "${flag.completes.join(" ")}" -- "$cur")); return ;;`;
  }
  return undefined;
}

function bash<Call>(root: Command<Call>, globals: readonly NamedFlag[]): string {
  const all = entries(root);
  const flags = [...globals, ...all.flatMap((entry) => flagList(entry.command.flags))];
  const valued = [
    ...new Set(flagWords(flags.filter((flag) => flag.kind !== "boolean")).split(" ")),
  ];
  const named = new Map<string, NamedFlag>();
  for (const flag of flags) if (!named.has(flag.name)) named.set(flag.name, flag);
  const values = [...named.values()].flatMap((flag) => valueCase(flag) ?? []);
  const steps = all.map((entry) => {
    const parent = entry.path.includes(" ") ? entry.path.slice(0, entry.path.lastIndexOf(" ")) : "";
    return `      "${parent}:0:${entry.command.name}") path="${entry.path}"; args=0; continue ;;`;
  });
  const flagCases = [
    `    "") words="${flagWords(flagList(root.flags))}" ;;`,
    ...all.map(
      (entry) => `    "${entry.path}") words="${flagWords(flagList(entry.command.flags))}" ;;`,
    ),
  ];
  const children = (command: Command<Call> | undefined): string =>
    (command?.subcommands ?? []).map((sub) => sub.name).join(" ");
  const nested = all
    .filter((entry) => (entry.command.subcommands ?? []).length > 0)
    .map(
      (entry) =>
        `    "${entry.path}:0") COMPREPLY=($(compgen -W "${children(entry.command)}" -- "$cur")) ;;`,
    );
  const topics = (root.subcommands ?? []).map((command) => command.name).join(" ");
  return `# bash completion for things3
_things3() {
  local cur="\${COMP_WORDS[COMP_CWORD]}" prev="" path="" args=0 skip=0 i word words=""
  for ((i = 1; i < COMP_CWORD; i++)); do
    word="\${COMP_WORDS[i]}"
    if ((skip)); then skip=0; continue; fi
    if [[ "$word" == "=" ]]; then skip=1; continue; fi
    case "$word" in
      ${valued.join("|")}) [[ "\${COMP_WORDS[i+1]}" == "=" ]] || skip=1; continue ;;
      -*) continue ;;
    esac
    case "$path:$args:$word" in
${steps.join("\n")}
    esac
    args=$((args + 1))
  done
  ((COMP_CWORD > 0)) && prev="\${COMP_WORDS[COMP_CWORD-1]}"
  if [[ "$cur" == "=" ]]; then
    cur=""
  elif [[ "$prev" == "=" ]] && ((COMP_CWORD > 1)); then
    prev="\${COMP_WORDS[COMP_CWORD-2]}"
  fi
  case "$prev" in
${values.join("\n")}
    ${valued.join("|")}) COMPREPLY=(); return ;;
  esac
  if [[ "$cur" == -* ]]; then
    case "$path" in
${flagCases.join("\n")}
    esac
    COMPREPLY=($(compgen -W "$words ${flagWords(globals)}" -- "$cur"))
    return
  fi
  case "$path:$args" in
    ":0") COMPREPLY=($(compgen -W "${topics}" -- "$cur")) ;;
${nested.join("\n")}
    "completion:0") COMPREPLY=($(compgen -W "bash zsh fish" -- "$cur")) ;;
    help:*) COMPREPLY=($(compgen -W "${topics}" -- "$cur")) ;;
  esac
}
complete -F _things3 things3
`;
}

function quoted(text: string): string {
  return `'${text.replaceAll("\\", "\\\\").replaceAll("'", "\\'")}'`;
}

function fishFlag(flag: NamedFlag, condition: string): string {
  const short = flag.short === undefined ? "" : ` -s ${flag.short}`;
  let value = "";
  if (flag.completes === "path") value = " -r -F";
  else if (flag.completes !== undefined) value = ` -x -a ${quoted(flag.completes.join(" "))}`;
  else if (flag.kind !== "boolean") value = " -x";
  return `complete -c things3${condition} -l ${flag.name}${short}${value} -d ${quoted(flag.usage)}`;
}

function fish<Call>(root: Command<Call>, globals: readonly NamedFlag[]): string {
  const lines = ["# fish completion for things3", "complete -c things3 -f"];
  for (const command of root.subcommands ?? []) {
    lines.push(
      `complete -c things3 -n __fish_use_subcommand -a ${command.name} -d ${quoted(command.summary)}`,
    );
    const subs = command.subcommands ?? [];
    const inside = `__fish_seen_subcommand_from ${command.name}`;
    const own =
      subs.length === 0
        ? inside
        : `${inside}; and not __fish_seen_subcommand_from ${subs.map((sub) => sub.name).join(" ")}`;
    for (const flag of flagList(command.flags)) lines.push(fishFlag(flag, ` -n ${quoted(own)}`));
    for (const sub of subs) {
      lines.push(`complete -c things3 -n ${quoted(own)} -a ${sub.name} -d ${quoted(sub.summary)}`);
      const nested = ` -n ${quoted(`${inside}; and __fish_seen_subcommand_from ${sub.name}`)}`;
      for (const flag of flagList(sub.flags)) lines.push(fishFlag(flag, nested));
    }
  }
  lines.push(
    `complete -c things3 -n ${quoted("__fish_seen_subcommand_from completion")} -a 'bash zsh fish'`,
  );
  for (const flag of flagList(root.flags)) lines.push(fishFlag(flag, " -n __fish_use_subcommand"));
  for (const flag of globals) lines.push(fishFlag(flag, ""));
  return `${lines.join("\n")}\n`;
}
