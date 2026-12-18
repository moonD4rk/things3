import type { Host, Launcher, ProgramResult } from "./host.ts";

/** What a test decides about its machine; the rest is a machine with nothing on it. */
export interface FakeHostOptions {
  readonly platform?: string;
  readonly home?: string;
  readonly variables?: Readonly<Record<string, string>>;
  /** The programs on PATH, by name, with their paths. */
  readonly programs?: Readonly<Record<string, string>>;
  readonly launcher?: Launcher;
  /** Answers a program that is run; without it every program exits 0 in silence. */
  readonly run?: (program: string, args: readonly string[]) => ProgramResult;
}

/** A machine for tests, with a record of the programs that were run on it. */
export interface FakeHost extends Host {
  /** Each program run, with its arguments, in order. */
  readonly ran: readonly (readonly string[])[];
}

/** Builds a machine for tests. */
export function fakeHost(options: FakeHostOptions = {}): FakeHost {
  const ran: string[][] = [];
  return {
    platform: options.platform ?? "darwin",
    home: options.home ?? "/nonexistent/things3-test-home",
    variable: (name) => options.variables?.[name],
    find: (program) => options.programs?.[program],
    run: (program, args) => {
      ran.push([program, ...args]);
      return Promise.resolve(options.run?.(program, args) ?? { code: 0, stdout: "", stderr: "" });
    },
    launcher: options.launcher ?? { portable: ["things3"], absolute: ["things3"] },
    ran,
  };
}
