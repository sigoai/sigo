import { describe, expect, test } from "vitest";

import { AGENT_ICON_CATALOG } from "../../ui/agent-icons/catalog.ts";
import {
  agentChromeIcon,
  agentVector,
  hexColor,
  paneChromeOf,
  rectPath,
} from "./pane-chrome-icons.ts";

describe("pane title bar agent marks (SIGO-529)", () => {
  test("parses hex colors and falls back to opaque black", () => {
    expect(hexColor("#1783FF")).toEqual({ r: 0x17, g: 0x83, b: 0xff, alpha: 1 });
    expect(hexColor("#fff")).toEqual({ r: 255, g: 255, b: 255, alpha: 1 });
    expect(hexColor("nope")).toEqual({ r: 0, g: 0, b: 0, alpha: 1 });
  });

  test("turns rects into closed paths, rounding corners when rx is set", () => {
    expect(rectPath(1, 2, 10, 4)).toBe("M1 2H11V6H1Z");
    expect(rectPath(0, 0, 10, 10, 2)).toBe(
      "M2 0H8A2 2 0 0 1 10 2V8A2 2 0 0 1 8 10H2A2 2 0 0 1 0 8V2A2 2 0 0 1 2 0Z",
    );
  });

  test("gives every catalog entry at least one drawable layer", () => {
    for (const entry of AGENT_ICON_CATALOG) {
      const vector = agentVector(entry);
      expect(vector.key).toBe(`agent:${entry.id}`);
      expect(vector.layers.length).toBeGreaterThan(0);
      for (const layer of vector.layers) expect(layer.fill ?? layer.stroke).toBeDefined();
    }
  });

  test("keeps brand paint: Kimi's blue dot and currentColor body, Codex's gradient, Antigravity's masked blurred blobs", () => {
    const kimi = agentChromeIcon("kimi");
    expect(kimi.tone).toBe("strong");
    expect(kimi.vector.layers.map((layer) => layer.fill)).toEqual([
      { r: 0x17, g: 0x83, b: 0xff, alpha: 1 },
      "current",
    ]);
    const codex = agentChromeIcon("codex").vector.layers[0]?.fill;
    expect(codex).toMatchObject({ from: [12, 3], to: [12, 21] });
    const antigravity = agentChromeIcon("agy").vector.layers;
    expect(antigravity.every((layer) => layer.clip && (layer.blur ?? 0) > 0)).toBe(true);
  });

  test("tints monochrome marks and draws plain terminals with the stroked shell mark", () => {
    const shell = agentChromeIcon(undefined);
    expect(shell.vector.key).toBe("agent:shell");
    expect(shell.vector.layers[0]).toMatchObject({ stroke: "current", strokeWidth: 2 });
    expect(agentChromeIcon("claude").tone).toBe("brand");
    expect(agentChromeIcon(undefined)).toBe(shell);
  });

  test("maps card content to renderer metadata (exited and offline mute the title)", () => {
    const base = {
      focused: false,
      title: "Build",
      subtitle: "codex · main",
      agent: "codex",
      offline: false,
      caption: undefined,
      menu: true,
      grid: { cols: 80, rows: 24 },
      views: undefined,
    } as const;
    expect(paneChromeOf({ ...base, status: "attention" })).toMatchObject({
      status: "attention",
      muted: false,
      subtitle: "codex · main",
      grid: { cols: 80, rows: 24 },
    });
    // The Terminal | Chat switch passes through, so the renderer keeps its width clear (decision 0115).
    expect(paneChromeOf({ ...base, status: "idle", views: "chat" })).toMatchObject({
      views: "chat",
    });
    expect(paneChromeOf({ ...base, status: "exited" })).toMatchObject({
      status: "exited",
      muted: true,
    });
    expect(paneChromeOf({ ...base, status: "active", offline: true })).toMatchObject({
      status: "offline",
      muted: true,
    });
  });
});
