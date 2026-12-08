import { afterEach, describe, expect, it, vi } from "vitest";

import { warmFonts, WARMUP_TEXT } from "./font-warmup.ts";

describe("warmFonts", () => {
  afterEach(() => vi.restoreAllMocks());

  it("离屏排版界面用到的字号字重组合，同一任务里移除", () => {
    const appended: HTMLElement[] = [];
    const append = document.body.append.bind(document.body);
    vi.spyOn(document.body, "append").mockImplementation((...nodes) => {
      for (const node of nodes) if (node instanceof HTMLElement) appended.push(node);
      append(...nodes);
    });
    const layout = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect");

    warmFonts();

    expect(appended).toHaveLength(1);
    const host = appended[0]!;
    expect(host.getAttribute("aria-hidden")).toBe("true");
    expect(host.style.visibility).toBe("hidden");
    const spans = [...host.children];
    // 2 font families x 3 sizes x 3 weights.
    expect(spans).toHaveLength(18);
    expect(spans.every((span) => span.textContent === WARMUP_TEXT)).toBe(true);
    expect(spans.map((span) => span.className)).toContain("font-sans text-label font-medium");
    expect(WARMUP_TEXT).toContain("等你回复");
    expect(WARMUP_TEXT).toContain("下一个");
    expect(layout).toHaveBeenCalled();
    expect(host.isConnected).toBe(false);
  });
});
