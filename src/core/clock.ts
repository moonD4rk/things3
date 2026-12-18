/** Clock supplies the current instant, so tests and every runtime agree on what "now" is. */
export interface Clock {
  /** now returns milliseconds since the Unix epoch. */
  now(): number;
}

/** systemClock reads the platform clock. */
export const systemClock: Clock = { now: () => Date.now() };
