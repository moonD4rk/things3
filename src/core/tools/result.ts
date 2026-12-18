import { WriteRefusedError } from "../backend.ts";
import { InputError } from "../change/change.ts";
import type { ChecklistItem, Item, Ref } from "../readmodel/model.ts";
import { AmbiguousError, NotFoundError, ReadOnlyError } from "../resolve/resolve.ts";
import type { Match } from "../resolve/resolve.ts";

/** The machine-readable vocabulary a model corrects itself against. */
export type ErrorCode = "invalid_input" | "not_found" | "ambiguous" | "execution_failed";

/** One item of an ambiguity report. */
export interface Candidate {
  readonly uuid: string;
  readonly type: Match["type"];
  readonly title: string;
}

/** A failure reported inside the result, next to success false. */
export interface ToolError {
  readonly code: ErrorCode;
  readonly message: string;
  readonly hint?: string;
  readonly candidates?: readonly Candidate[];
}

/** One checklist line of a to-do. */
export interface ChecklistOutput {
  readonly uuid: string;
  readonly title: string;
  readonly status: ChecklistItem["status"];
}

/** A to-do or project as the tools report it. Empty fields are left out. */
export interface ItemOutput {
  readonly type: Item["type"];
  readonly uuid: string;
  readonly title: string;
  readonly status: Item["status"];
  readonly start: Item["start"];
  readonly notes?: string;
  readonly notes_truncated?: boolean;
  readonly project?: Ref;
  readonly area?: Ref;
  readonly heading?: Ref;
  readonly tags?: readonly string[];
  readonly when?: string;
  readonly deadline?: string;
  readonly reminder?: string;
  readonly checklist?: readonly ChecklistOutput[];
  readonly evening?: boolean;
  readonly repeating?: boolean;
  readonly repeat?: string;
  readonly template?: boolean;
  readonly trashed?: boolean;
  readonly completed_at?: string;
}

/** An area as list_areas reports it. */
export interface AreaOutput {
  readonly uuid: string;
  readonly title: string;
  readonly tags?: readonly string[];
}

/** A tag as list_tags reports it. */
export interface TagOutput {
  readonly uuid: string;
  readonly title: string;
  readonly shortcut?: string;
}

/** The envelope of every list: items is never null, and total and pages describe the whole. */
export interface PageResult<T> {
  readonly success: boolean;
  readonly error?: ToolError;
  readonly items: readonly T[];
  readonly total: number;
  readonly page: number;
  readonly pages: number;
}

/** The answer of get; a project brings its open to-dos and its headings. */
export interface GetResult {
  readonly success: boolean;
  readonly error?: ToolError;
  readonly item?: ItemOutput;
  readonly todos?: readonly ItemOutput[];
  readonly headings?: readonly Ref[];
}

/** The answer of a write: whether it succeeded, and whether it was seen in the database. */
export interface WriteResult {
  readonly success: boolean;
  readonly error?: ToolError;
  readonly verified: boolean;
  readonly message?: string;
  readonly item?: ItemOutput;
}

/** The answer of open: the link it built and whether it was followed on this machine. */
export interface OpenResult extends WriteResult {
  readonly url?: string;
  readonly opened?: boolean;
}

/** The most candidates an ambiguity report lists. */
export const maxCandidates = 10;

/**
 * Maps a failure to the error a tool reports: the request's own faults by their kind, and anything
 * else as an execution failure, with the refusal's own hint or else `hint`.
 */
export function toolError(error: unknown, hint?: string): ToolError {
  if (error instanceof InputError || error instanceof ReadOnlyError) {
    return { code: "invalid_input", message: error.message };
  }
  if (error instanceof NotFoundError) return { code: "not_found", message: error.message };
  if (error instanceof AmbiguousError) {
    return {
      code: "ambiguous",
      message: error.message,
      hint: "retry with one of the candidate UUIDs, or a 4+ character prefix",
      candidates: error.matches.slice(0, maxCandidates).map((match) => ({
        uuid: match.uuid,
        type: match.type,
        title: match.title,
      })),
    };
  }
  return executionFailed(error, error instanceof WriteRefusedError ? error.hint : hint);
}

/** The error of a backend that could not carry out a link, a write, or a sync. */
export function executionFailed(error: unknown, hint?: string): ToolError {
  return {
    code: "execution_failed",
    message: error instanceof Error ? error.message : String(error),
    ...(hint === undefined ? {} : { hint }),
  };
}
