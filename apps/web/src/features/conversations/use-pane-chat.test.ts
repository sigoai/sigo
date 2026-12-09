import { expect, test } from "vitest";

import { hasChatSource } from "./use-pane-chat.ts";

test("Chat source: matches the raw `claude-code` app core reports, not the `claude` display label", () => {
  // Regression: comparing against "claude" kept Chat disabled for real Claude panes.
  expect(hasChatSource("claude-code")).toBe(true);
  expect(hasChatSource("claude")).toBe(false);
  expect(hasChatSource("codex")).toBe(false);
  expect(hasChatSource(null)).toBe(false);
  expect(hasChatSource(undefined)).toBe(false);
});
