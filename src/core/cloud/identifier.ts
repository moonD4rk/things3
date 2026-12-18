const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

/** encodeBase58 encodes bytes in the Bitcoin alphabet, one leading "1" per leading zero byte. */
export function encodeBase58(bytes: Uint8Array): string {
  let value = 0n;
  let zeros = 0;
  let leading = true;
  for (const byte of bytes) {
    value = (value << 8n) | BigInt(byte);
    if (leading && byte === 0) zeros += 1;
    else leading = false;
  }
  let text = "";
  while (value > 0n) {
    text = alphabet.charAt(Number(value % 58n)) + text;
    value /= 58n;
  }
  return "1".repeat(zeros) + text;
}

/** decodeBase58 decodes Bitcoin-alphabet Base58, or returns undefined for any other character. */
export function decodeBase58(text: string): Uint8Array | undefined {
  let value = 0n;
  let zeros = 0;
  let leading = true;
  for (const char of text) {
    const digit = alphabet.indexOf(char);
    if (digit < 0) return undefined;
    value = value * 58n + BigInt(digit);
    if (leading && digit === 0) zeros += 1;
    else leading = false;
  }
  const bytes: number[] = [];
  while (value > 0n) {
    bytes.push(Number(value & 0xffn));
    value >>= 8n;
  }
  return Uint8Array.from([...Array.from({ length: zeros }, () => 0), ...bytes.toReversed()]);
}

/** isCanonicalIdentifier reports whether id is exactly the Base58 form of 16 bytes, as Things writes. */
export function isCanonicalIdentifier(id: string): boolean {
  const bytes = decodeBase58(id);
  return bytes?.length === 16 && encodeBase58(bytes) === id;
}

/** newIdentifier returns a canonical identifier for 16 fresh random bytes. */
export function newIdentifier(
  random: (bytes: Uint8Array<ArrayBuffer>) => void = fillRandom,
): string {
  const bytes = new Uint8Array(16);
  random(bytes);
  return encodeBase58(bytes);
}

function fillRandom(bytes: Uint8Array<ArrayBuffer>): void {
  crypto.getRandomValues(bytes);
}
