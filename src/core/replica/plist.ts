/** PlistValue is a decoded property list value. Dates and data stay as their text. */
export type PlistValue =
  | string
  | number
  | boolean
  | readonly PlistValue[]
  | { readonly [key: string]: PlistValue };

interface Tag {
  readonly name: string;
  readonly closing: boolean;
  readonly empty: boolean;
}

const tagPattern =
  /\s*(?:(?:<\?[^]*?\?>|<!--[^]*?-->|<!DOCTYPE[^>]*>)\s*)*<(\/?)([A-Za-z]+)[^>]*?(\/?)>/uy;
const scalars = new Set(["string", "integer", "real", "date", "data"]);

/** parsePlist decodes an XML property list, as the Things app stores a repeat rule, or returns undefined. */
export function parsePlist(xml: string): PlistValue | undefined {
  try {
    const reader = new PlistReader(xml);
    const root = reader.tag();
    if (root.name !== "plist" || root.closing || root.empty) return undefined;
    const value = reader.value(reader.tag());
    return reader.tag().name === "plist" ? value : undefined;
  } catch {
    return undefined;
  }
}

class PlistReader {
  readonly #xml: string;
  #position = 0;

  constructor(xml: string) {
    this.#xml = xml;
  }

  tag(): Tag {
    tagPattern.lastIndex = this.#position;
    const match = tagPattern.exec(this.#xml);
    if (match === null) throw new Error(`no tag at ${this.#position}`);
    this.#position = tagPattern.lastIndex;
    return { name: match[2] ?? "", closing: match[1] === "/", empty: match[3] === "/" };
  }

  value(tag: Tag): PlistValue {
    if (tag.closing) throw new Error(`unexpected </${tag.name}>`);
    if (tag.name === "true" || tag.name === "false") {
      if (!tag.empty) this.#close(tag.name);
      return tag.name === "true";
    }
    if (tag.name === "dict") return tag.empty ? {} : this.#dict();
    if (tag.name === "array") return tag.empty ? [] : this.#array();
    if (!scalars.has(tag.name)) throw new Error(`unknown element <${tag.name}>`);
    const text = tag.empty ? "" : this.#text(tag.name);
    if (tag.name === "integer" || tag.name === "real") {
      const number = Number(text.trim());
      if (text.trim() === "" || Number.isNaN(number)) throw new Error(`bad number ${text}`);
      return number;
    }
    return text;
  }

  #dict(): Readonly<Record<string, PlistValue>> {
    const dict: Record<string, PlistValue> = {};
    for (;;) {
      const tag = this.tag();
      if (tag.closing && tag.name === "dict") return dict;
      if (tag.name !== "key" || tag.closing) throw new Error(`expected <key>, got <${tag.name}>`);
      const key = tag.empty ? "" : this.#text("key");
      dict[key] = this.value(this.tag());
    }
  }

  #array(): readonly PlistValue[] {
    const array: PlistValue[] = [];
    for (;;) {
      const tag = this.tag();
      if (tag.closing && tag.name === "array") return array;
      array.push(this.value(tag));
    }
  }

  #text(name: string): string {
    const end = this.#xml.indexOf(`</${name}>`, this.#position);
    if (end === -1) throw new Error(`unclosed <${name}>`);
    const text = this.#xml.slice(this.#position, end);
    this.#position = end + name.length + 3;
    return unescapeXml(text);
  }

  #close(name: string): void {
    const tag = this.tag();
    if (!tag.closing || tag.name !== name) throw new Error(`expected </${name}>`);
  }
}

const entities: Readonly<Record<string, string>> = {
  lt: "<",
  gt: ">",
  amp: "&",
  quot: '"',
  apos: "'",
};

function unescapeXml(text: string): string {
  return text.replaceAll(/&(#x[0-9a-fA-F]+|#\d+|[a-z]+);/gu, (whole, entity: string) => {
    if (entity.startsWith("#x")) return String.fromCodePoint(Number.parseInt(entity.slice(2), 16));
    if (entity.startsWith("#")) return String.fromCodePoint(Number.parseInt(entity.slice(1), 10));
    return entities[entity] ?? whole;
  });
}
