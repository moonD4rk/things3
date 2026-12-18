import type { Item } from "../../../core/readmodel/model.ts";
import { resolveOne } from "../../../core/resolve/resolve.ts";
import { listIds, listNames, searchUrl, showUrl } from "../../../core/scheme/url.ts";
import type { ListName } from "../../../core/scheme/url.ts";
import { command } from "./context.ts";
import type { AnyCall } from "./context.ts";
import { UsageError } from "./parse.ts";
import { encode } from "./render.ts";

const openViews: readonly ListName[] = listNames.filter((list) => list !== "projects");

interface Link {
  readonly url: string;
  readonly message: string;
  readonly item?: Item;
}

async function linkTo(call: AnyCall, query: string | undefined): Promise<Link> {
  const name = query?.toLowerCase() ?? "today";
  const list = openViews.find((candidate) => candidate === name);
  if (list !== undefined) return { url: showUrl(listIds[list]), message: list };
  const { model } = await call.backend();
  const item = resolveOne(model, query ?? "", "open");
  return { url: showUrl(item.uuid), message: item.title, item };
}

/** Reveals an item, a built-in list, or a search in the app. */
export const openCommand = command({
  name: "open",
  use: "open [query|view]",
  summary: "Reveal an item, built-in list, or search in Things.app",
  group: "Actions",
  examples: [
    "things3 open",
    "things3 open today",
    'things3 open "Buy milk"',
    "things3 open --search invoice",
  ],
  args: [0, 1],
  flags: {
    search: {
      kind: "string",
      value: "text",
      usage: "open the app's search for this text instead of an item or list",
    },
    "dry-run": { kind: "boolean", usage: "print the things:/// URL without opening it" },
  },
  run: async (call) => {
    const search = call.flags.string("search") ?? "";
    const [query] = call.args;
    if (search !== "" && query !== undefined) {
      throw new UsageError(
        "--search opens the app's search; it cannot be combined with an item or view",
      );
    }
    const { url, message, item } =
      search === ""
        ? await linkTo(call, query)
        : { url: searchUrl(search), message: `search: ${search}`, item: undefined };
    const dryRun = call.flags.boolean("dry-run");
    const opened = dryRun ? false : await (await call.backend()).open(url);
    if (call.format !== "text") {
      const result = {
        action: "open",
        ...(dryRun ? { dry_run: true } : {}),
        verified: opened,
        url,
        ...(item === undefined ? {} : { type: item.type, uuid: item.uuid }),
        message,
      };
      call.env.stdout(encode(result, call.format));
      return;
    }
    call.env.stdout(opened ? `opened: ${message}\n` : `${url}\n`);
  },
});
