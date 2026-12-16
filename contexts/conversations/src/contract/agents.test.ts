import { describe, expect, test } from "vitest";

import { chatAgent, chatLaunch, missingChatSource } from "./agents.ts";

describe("Chat source", () => {
  test("matches the raw `claude-code` app core reports, not the `claude` display label", () => {
    // Regression: comparing against "claude" kept Chat disabled for real Claude panes.
    expect(missingChatSource("claude-code", false)).toBeUndefined();
    expect(missingChatSource("claude", false)).toBe("unsupported_agent");
    expect(missingChatSource(null, false)).toBe("not_agent_terminal");
    expect(missingChatSource(undefined, false)).toBe("not_agent_terminal");
  });

  test("Codex only when Sigo launched it with the Chat hook", () => {
    expect(missingChatSource("codex", true)).toBeUndefined();
    expect(missingChatSource("codex", false)).toBe("not_launched_by_sigo");
  });

  test("Antigravity only through the Chat bridge Sigo launched", () => {
    expect(missingChatSource("agy", true)).toBeUndefined();
    expect(missingChatSource("agy", false)).toBe("not_launched_by_sigo");
    // Antigravity's own TUI reports `antigravity`; nothing names its conversation.
    expect(missingChatSource("antigravity", true)).toBe("not_launched_by_sigo");
    expect(missingChatSource("opencode", true)).toBe("unsupported_agent");
  });
});

describe("agent registry", () => {
  test("finds an agent by the app it reports, and nothing for a label or an unknown app", () => {
    expect(chatAgent("claude-code")).toMatchObject({ name: "Claude Code", source: "transcript" });
    expect(chatAgent("codex")).toMatchObject({ source: "rollout", hook: "codex" });
    expect(chatAgent("agy")).toMatchObject({ source: "bridge", runtime: "antigravity" });
    expect(chatAgent("claude")).toBeUndefined();
    expect(chatAgent("__proto__")).toBeUndefined();
    expect(chatAgent(undefined)).toBeUndefined();
  });

  test("only Claude Code hands a stopped message back and suggests the next one", () => {
    expect(chatAgent("claude-code")).toMatchObject({ handsBack: true, suggests: true });
    for (const app of ["codex", "agy", "antigravity"])
      expect(chatAgent(app)).toMatchObject({ handsBack: false, suggests: false });
  });

  test("launches each runtime with its hook, or Antigravity as the Chat bridge", () => {
    expect(chatLaunch("claude-code")).toMatchObject({ app: "claude-code", hook: "claude" });
    expect(chatLaunch("codex")).toMatchObject({ app: "codex", hook: "codex" });
    expect(chatLaunch("antigravity")).toMatchObject({ app: "agy", source: "bridge" });
    expect(chatLaunch("antigravity")?.hook).toBeUndefined();
    expect(chatLaunch("opencode")).toBeUndefined();
  });
});
