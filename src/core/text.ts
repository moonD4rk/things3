/** Narrows to a string with at least one character, since an empty one means the caller gave nothing. */
export function nonEmpty(value: string | undefined): value is string {
  return value !== undefined && value !== "";
}

/** Reads a blank setting, such as an empty environment variable or flag, as one that is not set. */
export function emptyToUndefined(value: string | undefined): string | undefined {
  return value === "" ? undefined : value;
}

/** Compares two strings ignoring case, one code point at a time. */
export function equalsIgnoringCase(a: string, b: string): boolean {
  const left = Array.from(a);
  const right = Array.from(b);
  return (
    left.length === right.length && left.every((char, i) => fold(char) === fold(right[i] ?? ""))
  );
}

function fold(char: string): string {
  const lower = char.toLowerCase();
  const upperLower = char.toUpperCase().toLowerCase();
  // A code point whose case mapping expands, such as the sharp s, only equals itself.
  return Array.from(upperLower).length === 1
    ? upperLower
    : Array.from(lower).length === 1
      ? lower
      : char;
}
