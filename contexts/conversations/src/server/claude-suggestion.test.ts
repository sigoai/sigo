import { describe, expect, test } from "vitest";

import { claudeSuggestion } from "./claude-suggestion.ts";

const RULE = "─".repeat(60);

// The bottom of Claude Code 2.1.346's screen after a turn, as core reads it (text only).
function screen(input: string, below = RULE): string {
  return [
    "❯ Now write test_prime.py with a few pytest tests for it, but do not run them.",
    "",
    "⏺ Wrote test_prime.py with five tests.",
    "",
    "✻ Cooked for 6s · done 1:30 PM",
    "",
    "● full  $0.22  last $0.04  6s",
    RULE,
    input,
    below,
    "  ⏵⏵ auto mode on (shift+tab to cycle) · ← 4 agents",
  ].join("\n");
}

describe("claudeSuggestion", () => {
  test("reads the line in Claude Code's input box", () => {
    expect(claudeSuggestion(screen("❯ run the tests"))).toBe("run the tests");
  });

  test("an empty input, a new conversation's example, or an earlier message is no suggestion", () => {
    expect(claudeSuggestion(screen("❯ "))).toBeUndefined();
    expect(claudeSuggestion(screen('❯ Try "fix lint errors"'))).toBeUndefined();
    // A dialog in place of the input: the last prompt line is an earlier message, outside the box.
    expect(claudeSuggestion(screen("  1. Yes", "  2. No"))).toBeUndefined();
  });

  test("a draft over several lines is not one", () => {
    expect(claudeSuggestion(screen("❯ first line", "  second line"))).toBeUndefined();
  });
});
