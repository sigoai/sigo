import { describe, expect, it } from "vitest";

import { markSvg } from "./svg.ts";

describe("markSvg", () => {
  it("深底星云图标：黑底板加 97 个各自着色的点", () => {
    const svg = markSvg({
      size: 1024,
      variant: "main",
      paint: { kind: "nebula" },
      box: 768,
      plate: { color: "#000000" },
    });
    expect(svg).toContain('<rect x="0" y="0" width="1024" height="1024" rx="0" fill="#000000"/>');
    expect(svg).toContain('transform="translate(128 128) scale(32)"');
    expect(svg.match(/<path fill="#[0-9a-f]{6}"/g)).toHaveLength(97);
  });

  it("单色小尺寸版是一条 currentColor 路径", () => {
    const svg = markSvg({
      size: 24,
      variant: "small",
      paint: { kind: "mono", color: "currentColor" },
    });
    expect(svg.match(/<path /g)).toHaveLength(1);
    expect(svg).toContain('fill="currentColor"');
  });

  it("同一组参数输出逐字相同", () => {
    const options = { size: 32, variant: "small", paint: { kind: "mono", color: "#fff" } } as const;
    expect(markSvg(options)).toBe(markSvg(options));
  });
});
