import { beforeAll, describe, expect, it } from "vitest";

import { projectTerminalFlow } from "./flow.ts";
import { INFO, STYLE, decodeColor } from "./layout.ts";
import { loadVtModule, vtWasmPath } from "./node.ts";
import { createVtRuntime, type VtRuntime } from "./vt.ts";

const encoder = new TextEncoder();
let runtime: VtRuntime;

describe.runIf(vtWasmPath() !== undefined || process.env.CI !== undefined)(
  "Terminal flow projection from Ghostty",
  () => {
    beforeAll(async () => {
      runtime = await createVtRuntime(await loadVtModule());
    });

    it("reflows styled wide and combining characters without adding copied line breaks", () => {
      const terminal = runtime.createTerminal(8, 5, 10);
      try {
        terminal.write(encoder.encode("ab\x1b[1;31m界e\u0301\x1b[0m123456789\r\nnext"));
        const frame = terminal.capture(true);
        const flow = projectTerminalFlow(frame, 4, "flow");
        expect(flow?.lines.map((line) => line.text)).toEqual(["ab界e\u0301123456789", "next"]);
        expect(flow?.rows.map((row) => row.glyphs.map((glyph) => glyph.text).join(""))).toEqual([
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
        expect(terminal.capture(true).info[INFO.cols]).toBe(8);
      } finally {
        terminal.free();
      }
    });

    it("keeps the hyperlink target on both sides of the display wrap", () => {
      const terminal = runtime.createTerminal(10, 4, 10);
      try {
        terminal.write(
          encoder.encode("\x1b]8;;https://sigo.example/doc\x07abcdefghijk\x1b]8;;\x07"),
        );
        const flow = projectTerminalFlow(terminal.capture(true), 5, "flow");
        expect(flow?.lines.map((line) => line.text)).toEqual(["abcdefghijk"]);
        expect(flow?.rows.map((row) => row.glyphs.map((glyph) => glyph.text).join(""))).toEqual([
          "abcde",
          "fghij",
          "k",
        ]);
        expect(new Set(flow?.rows.flatMap((row) => row.glyphs.map((glyph) => glyph.link)))).toEqual(
          new Set(["https://sigo.example/doc"]),
        );
      } finally {
        terminal.free();
      }
    });

    it("leaves unclassified and alternate screens on the original grid", () => {
      const terminal = runtime.createTerminal(20, 5, 10);
      try {
        const primary = terminal.capture(true);
        expect(projectTerminalFlow(primary, 10, "grid")).toBeUndefined();
        terminal.write(encoder.encode("\x1b[?1049h\x1b[3;9Hfixed"));
        expect(projectTerminalFlow(terminal.capture(true), 10, "flow")).toBeUndefined();
      } finally {
        terminal.free();
      }
    });
  },
);
