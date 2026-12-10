import { expect, test } from "vitest";

import { missingChatSource } from "./use-pane-chat.ts";

test("Chat source: matches the raw `claude-code` app core reports, not the `claude` display label", () => {
  // Regression: comparing against "claude" kept Chat disabled for real Claude panes.
  expect(missingChatSource("claude-code", false)).toBeUndefined();
  expect(missingChatSource("claude", false)).toBe("unsupported_agent");
  expect(missingChatSource(null, false)).toBe("not_agent_terminal");
  expect(missingChatSource(undefined, false)).toBe("not_agent_terminal");
});

test("Chat source: Codex only when Sigo launched it with the Chat hook", () => {
  expect(missingChatSource("codex", true)).toBeUndefined();
  expect(missingChatSource("codex", false)).toBe("not_launched_by_sigo");
});
