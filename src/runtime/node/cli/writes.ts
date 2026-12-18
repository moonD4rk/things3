import type { Backend, WriteOutcome } from "../../../core/backend.ts";
import {
  isVerified,
  outcomeItem,
  outcomeMessage,
  WriteRefusedError,
} from "../../../core/backend.ts";
import {
  firstWritableDay,
  InputError,
  parseDate,
  parseTimeOfDay,
  parseWhen,
} from "../../../core/change/change.ts";
import { AmbiguousError, NotFoundError, ReadOnlyError } from "../../../core/resolve/resolve.ts";
import { equalsIgnoringCase, nonEmpty } from "../../../core/text.ts";
import { itemOutput } from "../../../core/tools/convert.ts";
import type { EditInput } from "../../../core/tools/schemas.ts";
import {
  addProjectAction,
  addTodoAction,
  completeAction,
  editAction,
  moveAction,
  scheduleAction,
} from "../../../core/tools/writes.ts";
import type { WriteAction } from "../../../core/tools/writes.ts";
import { command } from "./context.ts";
import type { AnyCall, Call } from "./context.ts";
import type { Command, Flag, Flags } from "./parse.ts";
import { UsageError } from "./parse.ts";
import { encode, itemLine } from "./render.ts";

const writeFlags = {
  "dry-run": {
    kind: "boolean",
    usage:
      "print what would be sent (a things:/// URL, or a Things Cloud commit) without sending it",
  },
  "no-verify": { kind: "boolean", usage: "skip reading the change back after sending it" },
} satisfies Flags;

const notesFlag = { kind: "string", value: "text", usage: "notes" } satisfies Flag;
const whenFlag = {
  kind: "string",
  usage: "when: today|tomorrow|evening|anytime|someday|YYYY-MM-DD",
  completes: ["today", "tomorrow", "evening", "anytime", "someday"],
} satisfies Flag;
const deadlineFlag = {
  kind: "string",
  value: "date",
  usage: "deadline (YYYY-MM-DD)",
} satisfies Flag;
const reminderFlag = {
  kind: "string",
  value: "time",
  usage: "reminder time (HH:MM)",
} satisfies Flag;
const tagsFlag = { kind: "string", usage: "tags (comma-separated)" } satisfies Flag;
const areaPlacement = {
  kind: "string",
  usage: "place in an area (name, prefix, or UUID)",
} satisfies Flag;

function splitTags(text: string | undefined): string[] {
  return (text ?? "")
    .split(",")
    .map((tag) => tag.trim())
    .filter((tag) => tag !== "");
}

function listed(values: readonly string[]): readonly string[] | null {
  return values.length === 0 ? null : values;
}

/** The values the tools read as dates and times. */
interface Timing {
  readonly when?: string | undefined;
  readonly deadline?: string | undefined;
  readonly reminder?: string | undefined;
}

// The tools read an empty value as unset, but a date or time given empty on the command line is a mistake.
function refuseEmpty(timing: Timing): void {
  if (timing.when === "") parseWhen("", firstWritableDay);
  if (timing.deadline === "") parseDate("deadline", "");
  if (timing.reminder === "") parseTimeOfDay("");
}

const localHint = "write commands require macOS with Things installed";

// A failure of the request itself says what to change; any other failure of a local write is the app's.
function isAppFailure(error: unknown): error is Error {
  return (
    error instanceof Error &&
    !(
      error instanceof InputError ||
      error instanceof ReadOnlyError ||
      error instanceof NotFoundError ||
      error instanceof AmbiguousError ||
      error instanceof UsageError ||
      error instanceof WriteRefusedError
    )
  );
}

async function write(call: AnyCall, action: string, run: WriteAction): Promise<void> {
  const backend = await call.backend();
  report(call, action, await send(backend, run), backend);
}

async function send(backend: Backend, run: WriteAction): Promise<WriteOutcome> {
  const { writer } = backend;
  if (writer === undefined) {
    throw new Error("writes through Things Cloud are off; set THINGS_WRITES=1 to turn them on");
  }
  try {
    return await run(writer, backend);
  } catch (error) {
    if (backend.kind === "local" && isAppFailure(error)) {
      throw new Error(`${error.message} (${localHint})`, { cause: error });
    }
    throw error;
  }
}

function report(call: AnyCall, action: string, outcome: WriteOutcome, backend: Backend): void {
  const dryRun = call.selection.writeMode === "preview";
  const item = outcomeItem(outcome);
  const message = outcomeMessage(outcome, backend.kind);
  const verified = isVerified(outcome);
  const calendar = backend.model.calendar;
  if (call.format !== "text") {
    const result = {
      action,
      ...(dryRun ? { dry_run: true } : {}),
      verified,
      ...(outcome.status === "preview" && outcome.url !== undefined ? { url: outcome.url } : {}),
      ...(outcome.status === "preview" && outcome.commit !== undefined
        ? { commit: outcome.commit }
        : {}),
      ...(item === undefined
        ? {}
        : { type: item.type, item: itemOutput(item, calendar), uuid: item.uuid }),
      ...(message === undefined ? {} : { message }),
    };
    call.env.stdout(encode(result, call.format));
    return;
  }
  if (outcome.status === "preview") {
    if (outcome.url !== undefined) call.env.stdout(`${outcome.url}\n`);
    if (outcome.commit !== undefined) {
      call.env.stdout(`${JSON.stringify(outcome.commit, null, 2)}\n`);
    }
    return;
  }
  if (!verified) {
    // The plain caveat adds nothing to the line on stdout, so only a detailed one is shown.
    const plain = outcome.status === "unconfirmed" && outcome.detail === undefined;
    if (message !== undefined && !plain) call.env.stderr(`${message}\n`);
    const sent = backend.kind === "local" ? "sent to Things" : "committed to Things Cloud";
    call.env.stdout(`${action}: ${sent} (not yet confirmed)\n`);
    return;
  }
  if (message !== undefined) call.env.stderr(`${message}\n`);
  call.env.stdout(
    `${action}: ${item === undefined ? (message ?? "") : itemLine(item, calendar)}\n`,
  );
}

const addProjectCommand = command({
  name: "project",
  use: "project <title>",
  summary: "Add a project",
  examples: [
    'things3 add project "Website" --area Work --tags q3',
    'things3 add project "Trip" --todos Flights --todos Hotel',
  ],
  args: [1, 1],
  flags: {
    notes: notesFlag,
    when: whenFlag,
    deadline: deadlineFlag,
    reminder: reminderFlag,
    tags: tagsFlag,
    area: areaPlacement,
    todos: { kind: "strings", value: "title", usage: "initial todo (repeatable)" },
    ...writeFlags,
  },
  run: (call) => {
    const { flags } = call;
    const [title = ""] = call.args;
    const input = {
      title,
      notes: flags.string("notes"),
      when: flags.string("when"),
      deadline: flags.string("deadline"),
      reminder: flags.string("reminder"),
      tags: splitTags(flags.string("tags")),
      area: flags.string("area"),
      todos: flags.strings("todos"),
    };
    refuseEmpty(input);
    return write(call, "add", addProjectAction(input));
  },
});

function completeCommand(name: "done" | "cancel"): Command<Call> {
  const verb = name === "done" ? "Complete" : "Cancel";
  const sample = name === "done" ? '"Buy milk"' : '"Old task"';
  return command({
    name,
    use: `${name} <query>`,
    summary: `${verb} a todo or project`,
    group: "Actions",
    examples: [`things3 ${name} ${sample}`, `things3 ${name} a1b2c3d4 --dry-run`],
    args: [1, 1],
    flags: writeFlags,
    run: (call) => {
      const [target = ""] = call.args;
      const status = name === "done" ? "completed" : "canceled";
      return write(call, name, completeAction({ target, status }));
    },
  });
}

const whenKeywords = new Set(["today", "tomorrow", "evening", "anytime", "someday"]);

const editFlags = {
  title: { kind: "string", value: "text", usage: "set the title" },
  notes: { kind: "string", value: "text", usage: "replace the notes" },
  "clear-notes": { kind: "boolean", usage: "clear the notes" },
  "prepend-notes": { kind: "string", value: "text", usage: "prepend to the notes" },
  "append-notes": { kind: "string", value: "text", usage: "append to the notes" },
  deadline: { kind: "string", value: "date", usage: "set the deadline (YYYY-MM-DD)" },
  "clear-deadline": { kind: "boolean", usage: "clear the deadline" },
  reminder: {
    kind: "string",
    value: "time",
    usage: "set the reminder time (HH:MM), keeping the scheduled day",
  },
  tags: { kind: "string", usage: "replace tags (comma-separated)" },
  "clear-tags": { kind: "boolean", usage: "remove every tag" },
  "add-tags": { kind: "string", usage: "add tags (comma-separated)" },
  checklist: {
    kind: "strings",
    value: "item",
    usage: "replace the checklist with this item (repeatable; todos only)",
  },
  "clear-checklist": { kind: "boolean", usage: "remove the checklist" },
  "prepend-checklist": {
    kind: "strings",
    value: "item",
    usage: "add a checklist item at the top (repeatable)",
  },
  "append-checklist": {
    kind: "strings",
    value: "item",
    usage: "add a checklist item at the bottom (repeatable)",
  },
} satisfies Flags;

// Empty text to add and empty lists change nothing.
function isBlank(edit: EditInput): boolean {
  const given = [edit.title, edit.notes, edit.deadline, edit.reminder].some(
    (value) => value !== undefined,
  );
  const switched = [edit.clear_notes, edit.clear_deadline, edit.clear_tags, edit.clear_checklist];
  const lists = [
    edit.tags,
    edit.add_tags,
    edit.checklist,
    edit.prepend_checklist,
    edit.append_checklist,
  ];
  return (
    !given &&
    !switched.includes(true) &&
    !nonEmpty(edit.prepend_notes) &&
    !nonEmpty(edit.append_notes) &&
    lists.every((list) => (list ?? []).length === 0)
  );
}

/** The commands that change items, in help order. */
export const writeCommands: readonly Command<Call>[] = [
  command({
    name: "add",
    use: "add <title>",
    summary: "Add a todo",
    group: "Actions",
    examples: [
      'things3 add "Buy milk" --when today',
      'things3 add "Email Bob" --project Work --tags urgent',
      'things3 add "Plan trip" --checklist Flights --checklist Hotel',
    ],
    args: [1, 1],
    flags: {
      notes: notesFlag,
      when: whenFlag,
      deadline: deadlineFlag,
      reminder: reminderFlag,
      project: { kind: "string", usage: "place in a project (name, prefix, or UUID)" },
      area: areaPlacement,
      heading: { kind: "string", usage: "place under a heading (requires --project)" },
      tags: tagsFlag,
      checklist: { kind: "strings", value: "item", usage: "checklist item (repeatable)" },
      ...writeFlags,
    },
    exclusive: [
      ["project", "area"],
      ["area", "heading"],
    ],
    subcommands: [addProjectCommand],
    run: (call) => {
      const { flags } = call;
      const [title = ""] = call.args;
      const input = {
        title,
        notes: flags.string("notes"),
        when: flags.string("when"),
        deadline: flags.string("deadline"),
        reminder: flags.string("reminder"),
        tags: splitTags(flags.string("tags")),
        checklist: flags.strings("checklist"),
        project: flags.string("project"),
        area: flags.string("area"),
        heading: flags.string("heading"),
      };
      refuseEmpty(input);
      if (nonEmpty(input.heading) && !nonEmpty(input.project)) {
        throw new UsageError("--heading requires --project");
      }
      return write(call, "add", addTodoAction(input));
    },
  }),
  completeCommand("done"),
  completeCommand("cancel"),
  command({
    name: "schedule",
    use: "schedule <query> <when>",
    summary: "Schedule a todo or project (the app's When)",
    group: "Actions",
    examples: [
      'things3 schedule "Buy milk" today',
      "things3 schedule a1b2c3d4 evening",
      'things3 schedule "Report" 2026-08-01 --reminder 09:00',
    ],
    args: [2, 2],
    flags: {
      reminder: {
        kind: "string",
        value: "time",
        usage: "also set a reminder time (HH:MM); needs a day, not anytime or someday",
      },
      ...writeFlags,
    },
    run: (call) => {
      const [target = "", when = ""] = call.args;
      const input = { target, when, reminder: call.flags.string("reminder") };
      refuseEmpty(input);
      return write(call, "schedule", scheduleAction(input));
    },
  }),
  command({
    name: "move",
    use: "move <query>",
    summary: "Move a todo or project to a project or area (the app's Move)",
    group: "Actions",
    examples: ['things3 move "Buy milk" --to Groceries', "things3 move a1b2c3d4 --to Work"],
    args: [1, 1],
    flags: {
      to: { kind: "string", usage: "destination project or area (required)", value: "destination" },
      ...writeFlags,
    },
    required: ["to"],
    run: async (call) => {
      const [target = ""] = call.args;
      const to = call.flags.string("to") ?? "";
      if (equalsIgnoringCase(to, "inbox")) {
        const { kind } = await call.backend();
        throw new InputError(
          kind === "cloud"
            ? "moving items to the Inbox is not supported; use the Things app"
            : "the Things URL scheme cannot move items to Inbox; use the Things app",
        );
      }
      if (whenKeywords.has(to.toLowerCase())) {
        throw new InputError('"--to" takes a project or area; use "things3 schedule" for dates');
      }
      await write(call, "move", moveAction({ target, to }));
    },
  }),
  command({
    name: "edit",
    use: "edit <query>",
    summary: "Edit a todo or project's attributes",
    group: "Actions",
    examples: [
      'things3 edit "Buy milk" --title "Buy oat milk"',
      "things3 edit a1b2c3d4 --add-tags urgent --reminder 09:00",
      'things3 edit "Report" --deadline 2026-08-01',
      'things3 edit "Pack" --append-checklist Passport --append-checklist Charger',
    ],
    args: [1, 1],
    flags: { ...editFlags, ...writeFlags },
    run: (call) => {
      const { flags } = call;
      const [target = ""] = call.args;
      const input: EditInput = {
        target,
        title: flags.string("title"),
        notes: flags.string("notes"),
        prepend_notes: flags.string("prepend-notes"),
        append_notes: flags.string("append-notes"),
        // The tools read empty notes as unset; on the command line --notes "" clears them.
        clear_notes: flags.boolean("clear-notes") || flags.string("notes") === "",
        deadline: flags.string("deadline"),
        clear_deadline: flags.boolean("clear-deadline"),
        reminder: flags.string("reminder"),
        tags: listed(splitTags(flags.string("tags"))),
        add_tags: listed(splitTags(flags.string("add-tags"))),
        clear_tags: flags.boolean("clear-tags"),
        checklist: listed(flags.strings("checklist")),
        prepend_checklist: listed(flags.strings("prepend-checklist")),
        append_checklist: listed(flags.strings("append-checklist")),
        clear_checklist: flags.boolean("clear-checklist"),
      };
      refuseEmpty(input);
      if (isBlank(input)) throw new InputError("nothing to edit; pass at least one flag");
      if (flags.has("notes") && flags.boolean("clear-notes")) {
        throw new InputError("notes and clear notes are mutually exclusive");
      }
      return write(call, "edit", editAction(input));
    },
  }),
];
