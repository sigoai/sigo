import { describe, expect, it } from "vitest";

import { projectFlowRows, type FlowGlyph, type FlowSourceRow } from "./flow.ts";
import { decodeColor, encodeRgbColor, STYLE, underlineStyle } from "./layout.ts";

function glyph(text: string, overrides: Partial<FlowGlyph> = {}): FlowGlyph {
  return {
    text,
    columns: 1,
    foreground: 0,
    background: 0,
    style: 0,
    ...overrides,
  };
}

describe("Terminal flow projection", () => {
  it("reflows styled wide and combining characters without adding copied line breaks", () => {
    const red = 0x0100_0001;
    const source: FlowSourceRow[] = [
      {
        wrapped: true,
        glyphs: [
          glyph("a"),
          glyph("b"),
          glyph("界", { columns: 2, foreground: red, style: STYLE.bold }),
          glyph("e\u0301", { foreground: red, style: STYLE.bold }),
          glyph("1"),
          glyph("2"),
          glyph("3"),
        ],
      },
      {
        wrapped: false,
        glyphs: [glyph("4"), glyph("5"), glyph("6"), glyph("7"), glyph("8"), glyph("9")],
      },
      {
        wrapped: false,
        glyphs: [glyph("n"), glyph("e"), glyph("x"), glyph("t")],
      },
    ];

    const flow = projectFlowRows(source, 4);
    expect(flow?.lines.map((line) => line.text)).toEqual(["ab界e\u0301123456789", "next"]);
    expect(flow?.rows.map((row) => row.glyphs.map((item) => item.text).join(""))).toEqual([
      "ab界",
      "e\u0301123",
      "4567",
      "89",
      "next",
    ]);
    expect(flow?.rows.map(({ line, startColumn }) => [line, startColumn])).toEqual([
      [0, 0],
      [0, 4],
      [0, 8],
      [0, 12],
      [1, 0],
    ]);
    const wide = flow?.rows[0]?.glyphs[2];
    expect(wide?.columns).toBe(2);
    expect((wide?.style ?? 0) & STYLE.bold).toBe(STYLE.bold);
    expect(decodeColor(wide?.foreground ?? 0)).toEqual({ kind: "palette", index: 1 });
  });

  it("keeps hyperlink targets across wrapped display rows", () => {
    const link = "https://sigo.example/doc";
    const source: FlowSourceRow[] = [
      {
        wrapped: false,
        glyphs: Array.from("abcdefghijk", (ch) => glyph(ch, { link })),
      },
    ];

    const flow = projectFlowRows(source, 5);
    expect(flow?.lines.map((line) => line.text)).toEqual(["abcdefghijk"]);
    expect(flow?.rows.map((row) => row.glyphs.map((item) => item.text).join(""))).toEqual([
      "abcde",
      "fghij",
      "k",
    ]);
    expect(new Set(flow?.rows.flatMap((row) => row.glyphs.map((item) => item.link)))).toEqual(
      new Set([link]),
    );
  });

  it("rejects non-positive or non-integer column counts", () => {
    expect(projectFlowRows([], 0)).toBeUndefined();
    expect(projectFlowRows([], -4)).toBeUndefined();
    expect(projectFlowRows([], 2.5)).toBeUndefined();
  });

  it("encodes and decodes RGB cell colors and underline styles", () => {
    const encoded = encodeRgbColor(0x12_34_56);
    expect(decodeColor(encoded)).toEqual({ kind: "rgb", rgb: 0x12_34_56 });
    expect(decodeColor(0)).toEqual({ kind: "default" });
    expect(underlineStyle(3 << 13)).toBe(3);
  });
});
