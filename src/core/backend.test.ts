import { describe, expect, it } from "vitest";
import { isVerified, outcomeMessage } from "./backend.ts";
import type { BackendKind, WriteOutcome } from "./backend.ts";

describe("outcomeMessage", () => {
  it.for<{ outcome: WriteOutcome; kind: BackendKind; message: string | undefined }>([
    { outcome: { status: "verified", item: undefined }, kind: "local", message: undefined },
    { outcome: { status: "preview", url: "things:///show" }, kind: "local", message: undefined },
    {
      outcome: { status: "unchanged", item: undefined },
      kind: "cloud",
      message: "nothing to change: the item is already as requested, so nothing was sent",
    },
    { outcome: { status: "sent" }, kind: "cloud", message: "verification skipped" },
    {
      outcome: { status: "ambiguous" },
      kind: "local",
      message: "sent to Things; several same-title items exist, cannot identify the created one",
    },
    {
      outcome: { status: "unconfirmed" },
      kind: "local",
      message: "sent to Things, not yet confirmed",
    },
    {
      outcome: { status: "unconfirmed", detail: "database is locked" },
      kind: "local",
      message: "sent to Things, not yet confirmed: database is locked",
    },
    {
      outcome: { status: "unconfirmed", detail: "HTTP 503" },
      kind: "cloud",
      message: "committed to Things Cloud, not yet read back: HTTP 503",
    },
    {
      outcome: { status: "differs", item: undefined, detail: "title of 1 object" },
      kind: "cloud",
      message:
        "committed to Things Cloud, but it reads back differently (title of 1 object); another device may have changed the item at the same moment",
    },
  ])("words $outcome.status on the $kind backend", ({ outcome, kind, message }) => {
    expect(outcomeMessage(outcome, kind)).toBe(message);
  });

  it("counts a write as verified only when the item is as asked", () => {
    expect(isVerified({ status: "verified", item: undefined })).toBe(true);
    expect(isVerified({ status: "unchanged", item: undefined })).toBe(true);
    expect(isVerified({ status: "sent" })).toBe(false);
    expect(isVerified({ status: "unconfirmed" })).toBe(false);
  });
});
