import { describe, expect, test } from "vitest";

import { chatAgent, chatLaunch, missingChatSource } from "./agents.ts";

describe("Chat source", () => {
  test("matches the raw `claude-code` app core reports, not the `claude` display label", () => {
    // Regression: comparing against "claude" kept Chat disabled for real Claude panes.
    expect(missingChatSource("claude-code")).toBeUndefined();
    expect(missingChatSource("claude")).toBe("unsupported_agent");
    expect(missingChatSource(null)).toBe("not_agent_terminal");
    expect(missingChatSource(undefined)).toBe("not_agent_terminal");
  });

  test("Codex always has a Chat source regardless of how it was started", () => {
    expect(missingChatSource("codex")).toBeUndefined();
  });

  test("Antigravity uses its native transcript adapter whether hand-typed or launched from Create menu", () => {
    expect(missingChatSource("antigravity")).toBeUndefined();
    expect(missingChatSource("agy")).toBe("unsupported_agent");
    expect(missingChatSource("opencode")).toBe("unsupported_agent");
  });
});

describe("agent registry", () => {
  test("finds an agent by the app it reports, and nothing for a label or an unknown app", () => {
    expect(chatAgent("claude-code")).toMatchObject({ name: "Claude Code", source: "transcript" });
    expect(chatAgent("codex")).toMatchObject({ source: "rollout", hook: "codex" });
    expect(chatAgent("antigravity")).toMatchObject({
      name: "Antigravity",
      runtime: "antigravity",
      program: "antigravity",
      source: "transcript",
    });
    expect(chatAgent("antigravity")?.hook).toBeUndefined();
    expect(chatAgent("agy")).toBeUndefined();
    expect(chatAgent("claude")).toBeUndefined();
    expect(chatAgent("__proto__")).toBeUndefined();
    expect(chatAgent(undefined)).toBeUndefined();
  });

  test("only Claude Code hands a stopped message back and suggests the next one", () => {
    expect(chatAgent("claude-code")).toMatchObject({ handsBack: true, suggests: true });
    for (const app of ["codex", "antigravity"])
      expect(chatAgent(app)).toMatchObject({ handsBack: false, suggests: false });
  });

  test("launches only runtimes that have a Chat hook", () => {
    expect(chatLaunch("claude-code")).toMatchObject({ app: "claude-code", hook: "claude" });
    expect(chatLaunch("codex")).toMatchObject({ app: "codex", hook: "codex" });
    expect(chatLaunch("antigravity")).toBeUndefined();
    expect(chatLaunch("opencode")).toBeUndefined();
  });
});
