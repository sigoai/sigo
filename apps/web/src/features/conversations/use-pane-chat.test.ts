import { expect, test } from "vitest";

import { missingChatSource, PANE_VIEW_STORED, shownView } from "./use-pane-chat.ts";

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

test("Chat source: Antigravity only through the Chat bridge Sigo launched", () => {
  expect(missingChatSource("agy", true)).toBeUndefined();
  expect(missingChatSource("agy", false)).toBe("not_launched_by_sigo");
  // Antigravity's own TUI reports `antigravity`; nothing names its conversation.
  expect(missingChatSource("antigravity", false)).toBe("not_launched_by_sigo");
});

test("view: a Chat bridge opens on Chat, other agents on Terminal, until one is chosen in the pane", () => {
  const nothingStored = 0;
  expect(shownView(nothingStored, "agy", true)).toBe("chat");
  expect(shownView(nothingStored, "claude-code", true)).toBe("terminal");
  expect(shownView(PANE_VIEW_STORED.terminal, "agy", true)).toBe("terminal");
  expect(shownView(PANE_VIEW_STORED.chat, "claude-code", true)).toBe("chat");
  expect(shownView(PANE_VIEW_STORED.chat, "claude-code", false)).toBe("terminal");
});
