import { goQuote } from "../quote.ts";
import { AmbiguousError, matchTitle, matchUuid, NotFoundError } from "../resolve/resolve.ts";

/** ErrorCode is the machine-readable vocabulary a model corrects itself against. */
export type ErrorCode = "invalid_input" | "not_found" | "ambiguous" | "execution_failed";

/** Candidate is one item of an ambiguity report. */
export interface Candidate {
  readonly uuid: string;
  readonly type: string;
  readonly title: string;
}

/** ToolError is a failure reported inside the result, next to success false. */
export interface ToolError {
  readonly code: ErrorCode;
  readonly message: string;
  readonly hint?: string;
  readonly candidates?: readonly Candidate[];
}

/** Ref is an inline reference to a related project, area, or heading. */
export interface Ref {
  readonly uuid: string;
  readonly title: string;
}

/** ChecklistOutput is one checklist line of a to-do. */
export interface ChecklistOutput {
  readonly uuid: string;
  readonly title: string;
  readonly status: string;
}

/** ItemOutput is a to-do or project as the tools report it. Empty fields are left out. */
export interface ItemOutput {
  readonly type: string;
  readonly uuid: string;
  readonly title: string;
  readonly status: string;
  readonly start: string;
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

/** AreaOutput is an area as list_areas reports it. */
export interface AreaOutput {
  readonly uuid: string;
  readonly title: string;
  readonly tags?: readonly string[];
}

/** TagOutput is a tag as list_tags reports it. */
export interface TagOutput {
  readonly uuid: string;
  readonly title: string;
  readonly shortcut?: string;
}

/** PageResult is the envelope of every list: items is never null, and total and pages describe the whole. */
export interface PageResult<T> {
  readonly success: boolean;
  readonly error?: ToolError;
  readonly items: readonly T[];
  readonly total: number;
  readonly page: number;
  readonly pages: number;
}

/** GetResult is the answer of get; a project brings its open to-dos and its headings. */
export interface GetResult {
  readonly success: boolean;
  readonly error?: ToolError;
  readonly item?: ItemOutput;
  readonly todos?: readonly ItemOutput[];
  readonly headings?: readonly Ref[];
}

/** WriteResult is the answer of a write: whether it succeeded, and whether it was seen in the database. */
export interface WriteResult {
  readonly success: boolean;
  readonly error?: ToolError;
  readonly verified: boolean;
  readonly message?: string;
  readonly item?: ItemOutput;
}

/** OpenResult is the answer of open: the link it built and whether it was followed on this machine. */
export interface OpenResult extends WriteResult {
  readonly url?: string;
  readonly opened?: boolean;
}

const maxCandidates = 10;

/** invalidInput reports a request the caller must fix. */
export function invalidInput(message: string): ToolError {
  return { code: "invalid_input", message };
}

/** notFound reports a query that matched nothing. */
export function notFound(query: string): ToolError {
  return { code: "not_found", message: `no item matches "${query}"` };
}

/** localFailureHint is the hint of a link or write that the Mac could not carry out. */
export const localFailureHint = "write tools require macOS with Things 3 installed and running";

/** executionFailed reports something the backend could not carry out: a link, a write, or a sync. */
export function executionFailed(error: unknown, hint = localFailureHint): ToolError {
  return {
    code: "execution_failed",
    message: error instanceof Error ? error.message : String(error),
    hint,
  };
}

/** resolutionError turns a resolution failure into a ToolError, and rethrows anything else. */
export function resolutionError(query: string, error: unknown): ToolError {
  if (error instanceof NotFoundError) return notFound(query);
  if (error instanceof AmbiguousError) {
    return {
      code: "ambiguous",
      message: `${goQuote(query)} matches ${error.matches.length} items`,
      hint: "retry with one of the candidate UUIDs, or a 4+ character prefix",
      candidates: error.matches.slice(0, maxCandidates).map((match) => ({
        uuid: matchUuid(match),
        type: match.kind,
        title: matchTitle(match),
      })),
    };
  }
  throw error;
}
