/** LogFields carries structured context for a log line; it must never hold credentials or item content. */
export type LogFields = Readonly<Record<string, string | number | boolean | null>>;

/** Logger is the logging contract the core is handed. */
export interface Logger {
  info(message: string, fields?: LogFields): void;
  warn(message: string, fields?: LogFields): void;
}

/** silentLogger discards everything. */
export const silentLogger: Logger = {
  info: () => undefined,
  warn: () => undefined,
};
