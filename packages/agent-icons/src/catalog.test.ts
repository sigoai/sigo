import { describe, expect, test } from "vitest";

import { resolveAgentIcon } from "./catalog.ts";

describe("resolveAgentIcon", () => {
  test("resolves canonical ids and aliases case-insensitively", () => {
    expect(resolveAgentIcon("claude")).toMatchObject({
      entry: { id: "claude", tint: false },
      label: "Claude Code",
    });
    expect(resolveAgentIcon("claude-code")).toMatchObject({
      entry: { id: "claude" },
      label: "Claude Code",
    });
    expect(resolveAgentIcon("AGY")).toMatchObject({
      entry: { id: "antigravity", tint: false },
      label: "Antigravity",
    });
    expect(resolveAgentIcon("cursor-agent")).toMatchObject({
      entry: { id: "cursor", tint: true },
      label: "Cursor",
    });
    expect(resolveAgentIcon("github-copilot")).toMatchObject({
      entry: { id: "copilot", tint: true },
      label: "Copilot",
    });
    expect(resolveAgentIcon("oh-my-pi")).toMatchObject({
      entry: { id: "omp", tint: true },
      label: "oh-my-pi",
    });
  });

  test("keeps bare 'agent' on the generic Agent mark rather than Cursor", () => {
    expect(resolveAgentIcon("agent")).toMatchObject({
      entry: { id: "agent", tint: true },
      label: "Agent",
    });
  });

  test("falls back to generic Agent for unknown non-empty names and respects fallback when empty", () => {
    expect(resolveAgentIcon("custom-agent", "shell")).toMatchObject({
      entry: { id: "agent" },
      label: "custom-agent",
    });
    expect(resolveAgentIcon(null, "shell")).toMatchObject({
      entry: { id: "shell" },
      label: "Shell",
    });
    expect(resolveAgentIcon("   ", "agent")).toMatchObject({
      entry: { id: "agent" },
      label: "Agent",
    });
  });
});
