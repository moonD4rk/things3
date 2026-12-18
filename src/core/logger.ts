/** Carries structured context for a log line; it must never hold credentials or item content. */
export type LogFields = Readonly<Record<string, string | number | boolean | null>>;

/** The logging contract the core is handed. */
export interface Logger {
  info(message: string, fields?: LogFields): void;
  warn(message: string, fields?: LogFields): void;
}

/** Discards everything. */
export const silentLogger: Logger = {
  info: () => undefined,
  warn: () => undefined,
};
