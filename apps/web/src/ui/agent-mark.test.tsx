import { AGENT_ICON_CATALOG } from "@sigo/agent-icons";
import { render, screen } from "@testing-library/react";
import { describe, expect, test } from "vitest";

import { AgentMark } from "./agent-mark.tsx";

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
