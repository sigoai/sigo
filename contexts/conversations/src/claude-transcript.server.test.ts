import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { parseClaudeLine, parseClaudeTranscript } from "./server/claude-transcript.ts";

const fixture = readFileSync(
  new URL("../test/fixtures/claude-basic.jsonl", import.meta.url),
  "utf8",
);

describe("Claude transcript adapter", () => {
  it("keeps only user messages and assistant text, in transcript order", () => {
    const { entries } = parseClaudeTranscript(fixture);
    expect(entries).toEqual([
      {
        id: "u1",
        kind: "user",
        text: "Add a retry to the fetch helper",
        at: "2026-12-09T03:00:00.000Z",
      },
      {
        id: "a-text",
        kind: "assistant",
        text: "I will add a retry with backoff.",
        at: "2026-12-09T03:00:03.000Z",
      },
      { id: "u2", kind: "user", text: "Thanks\n\nalso run tests", at: "2026-12-09T03:01:00.000Z" },
    ]);
  });

  it("counts unknown and malformed records instead of failing", () => {
    const { dropped } = parseClaudeTranscript(fixture);
    expect(dropped).toEqual({ unknown: 1, malformed: 1 });
  });

  it("handles a scrubbed real transcript: visible entries only, nothing unknown", () => {
    const real = readFileSync(
      new URL("../test/fixtures/claude-real-shape.jsonl", import.meta.url),
      "utf8",
    );
    const { entries, dropped } = parseClaudeTranscript(real);
    // Expected sequence counted independently from the fixture with a separate script.
    expect(entries.map(({ kind }) => kind)).toEqual([
      "user",
      "user",
      "assistant",
      "assistant",
      "assistant",
      "assistant",
    ]);
    expect(new Set(entries.map(({ id }) => id)).size).toBe(entries.length);
    expect(dropped).toEqual({ unknown: 0, malformed: 0 });
  });
});

describe("parseClaudeLine compaction summary", () => {
  it("surfaces the auto-compaction summary as its own kind, not a user message", () => {
    const line = JSON.stringify({
      type: "user",
      uuid: "u-summary",
      isSidechain: false,
      isCompactSummary: true,
      message: {
        role: "user",
        content: "This session is being continued from a previous conversation",
      },
    });
    expect(parseClaudeLine(line)).toEqual({
      kind: "entry",
      entry: {
        id: "u-summary",
        kind: "compaction",
        text: "This session is being continued from a previous conversation",
      },
    });
  });
});
