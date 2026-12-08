import { render, screen } from "@testing-library/react";
import { describe, expect, test } from "vitest";

import { AGENT_ICON_CATALOG, resolveAgentIcon } from "./agent-icons/catalog.ts";
import { AgentMark } from "./agent-mark.tsx";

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

describe("AgentMark", () => {
  test("renders bare SVG marks for every catalog entry without a monogram tile", () => {
    const { container } = render(
      <div>
        {AGENT_ICON_CATALOG.map((entry) => (
          <AgentMark key={entry.id} agent={entry.id} />
        ))}
      </div>,
    );
    for (const entry of AGENT_ICON_CATALOG) {
      const mark = container.querySelector(`[data-agent="${entry.id}"]`);
      expect(mark).not.toBeNull();
      expect(mark).toHaveAttribute("aria-label", entry.name);
      expect(mark).not.toHaveClass("bg-fill-regular");
      expect(mark?.querySelector("svg")).not.toBeNull();
    }
  });

  test("adapts kimi and codex for light and dark themes", () => {
    const { container } = render(
      <div>
        <AgentMark agent="kimi" />
        <AgentMark agent="codex" />
      </div>,
    );
    const kimi = container.querySelector('[data-agent="kimi"]');
    expect(kimi).toHaveClass("text-fg");
    const kimiFills = Array.from(kimi?.querySelectorAll("path") ?? []).map((p) =>
      p.getAttribute("fill"),
    );
    expect(kimiFills).toContain("currentColor");
    expect(kimiFills).toContain("#1783FF");

    const codex = container.querySelector('[data-agent="codex"]');
    const codexFills = Array.from(codex?.querySelectorAll("path") ?? []).map((p) =>
      p.getAttribute("fill"),
    );
    expect(codexFills).not.toContain("#fff");
  });

  test("scopes SVG defs ids uniquely when rendering multiple instances", () => {
    const { container } = render(
      <div>
        <AgentMark agent="codex" />
        <AgentMark agent="codex" />
        <AgentMark agent="antigravity" />
        <AgentMark agent="antigravity" />
        <AgentMark agent="kiro" />
        <AgentMark agent="kiro" />
      </div>,
    );
    const ids = Array.from(container.querySelectorAll("[id]")).map((el) => el.getAttribute("id"));
    expect(ids.length).toBeGreaterThan(6);
    expect(new Set(ids).size).toBe(ids.length);
  });

  test("supports sm (14px) and md (16px) sizes and explicit fallback", () => {
    render(
      <div>
        <AgentMark agent={null} fallback="agent" size="sm" />
        <AgentMark agent={null} fallback="shell" size="md" />
      </div>,
    );
    expect(screen.getByRole("img", { name: "Agent" })).toHaveClass("size-3.5", "text-fg-muted");
    expect(screen.getByRole("img", { name: "Shell" })).toHaveClass("size-4", "text-fg-muted");
  });
});
