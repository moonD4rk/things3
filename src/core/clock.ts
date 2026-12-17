/** Supplies the current instant, so tests and every runtime agree on what "now" is. */
export interface Clock {
  /** Returns milliseconds since the Unix epoch. */
  now(): number;
}

/** Reads the platform clock. */
export const systemClock: Clock = { now: () => Date.now() };
