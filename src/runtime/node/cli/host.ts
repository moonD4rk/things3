/** How another program ended and what it printed. */
export interface ProgramResult {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

/** The words that start this things3 again, before its own arguments. */
export interface Launcher {
  /** For a client started from a shell, which finds programs on PATH. */
  readonly portable: readonly string[];
  /** For a client started from the desktop, which may not. */
  readonly absolute: readonly string[];
}

/** The machine the command line runs on, as far as setup reaches into it. */
export interface Host {
  /** The platform as Node names it, such as `darwin` or `win32`. */
  readonly platform: string;
  readonly home: string;
  /** An environment variable, undefined when it is unset or empty. */
  readonly variable: (name: string) => string | undefined;
  /** The path of a program on PATH. */
  readonly find: (program: string) => string | undefined;
  /** Runs a program to its end; it rejects only when the program cannot be started. */
  readonly run: (program: string, args: readonly string[]) => Promise<ProgramResult>;
  readonly launcher: Launcher;
}

/** The name things3 is published under on npm. */
export const packageName = "@moond4rk/things3";

/** Writes a command line for a person to read, quoting the words that hold spaces. */
export function commandLine(words: readonly string[]): string {
  return words.map((word) => (/[\s"]/u.test(word) ? JSON.stringify(word) : word)).join(" ");
}
