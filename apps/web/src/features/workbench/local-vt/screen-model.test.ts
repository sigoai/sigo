// @vitest-environment node

import { CELL_WORDS, EXTRA_WORDS, INFO, INFO_WORDS, STYLE } from "@sigo/terminal-vt/layout";
import { ScreenWriter } from "@sigo/terminal-vt/screen";
import { describe, expect, it } from "vitest";

import { ScreenModel } from "./screen-model.ts";

// Hand-crafted screen SAB in terminal-vt layout packed format (without wasm): each cell is [codepoint, fg, bg, style],
// row extras word0 = used word count, records are [kind<<24 | byteLen, x | xEnd<<16, UTF-8 little-endian packed into u32].

const COLS = 12;
const ROWS = 2;

interface Row {
  text: string;
  links?: { x: number; xEnd: number; uri: string }[];
}

function linkRecord({ x, xEnd, uri }: { x: number; xEnd: number; uri: string }): number[] {
  const bytes = new TextEncoder().encode(uri);
  const padded = new Uint8Array(Math.ceil(bytes.length / 4) * 4);
  padded.set(bytes);
  return [(2 << 24) | bytes.length, x | (xEnd << 16), ...new Uint32Array(padded.buffer)];
}

function publish(rows: Row[]): SharedArrayBuffer {
  const writer = new ScreenWriter(COLS, ROWS);
  const cells = new Uint32Array(COLS * ROWS * CELL_WORDS);
  const extras = new Uint32Array(ROWS * EXTRA_WORDS);
  rows.forEach(({ text, links = [] }, y) => {
    Array.from(text).forEach((char, x) => {
      const base = (y * COLS + x) * CELL_WORDS;
      cells[base] = char.codePointAt(0) ?? 0;
      const linked = links.some((link) => x >= link.x && x <= link.xEnd);
      cells[base + 3] = linked ? STYLE.hyperlink | STYLE.underline : 0;
    });
    const words = links.flatMap(linkRecord);
    extras[y * EXTRA_WORDS] = words.length;
    extras.set(words, y * EXTRA_WORDS + 1);
  });
  const info = new Uint32Array(INFO_WORDS);
  info[INFO.cols] = COLS;
  info[INFO.rows] = ROWS;
  writer.publish(
    { cols: COLS, rows: ROWS, info, cells, extras, dirty: new Uint8Array(ROWS).fill(1) },
    "",
  );
  return writer.buffer;
}

describe("ScreenModel 的 OSC 8 超链接", () => {
  it("链接覆盖的格子带同一个编号，编号换回链接目标；链接外的格子没有编号", () => {
    const model = new ScreenModel(
      publish([
        { text: "see docs", links: [{ x: 4, xEnd: 7, uri: "https://sigo.example/doc" }] },
        { text: "again docs", links: [{ x: 6, xEnd: 9, uri: "https://sigo.example/doc" }] },
      ]),
    );
    const first = model.getLine(0) ?? [];
    const id = first[4]?.hyperlink_id ?? 0;
    expect(id).toBeGreaterThan(0);
    expect(first.slice(4, 8).map((cell) => cell.hyperlink_id)).toEqual([id, id, id, id]);
    expect(first.slice(0, 4).map((cell) => cell.hyperlink_id)).toEqual([0, 0, 0, 0]);
    expect(model.hyperlinkUri(id)).toBe("https://sigo.example/doc");
    // The same target on another row shares the same id.
    expect(model.getLine(1)?.[6]?.hyperlink_id).toBe(id);
  });

  it("不同目标编号不同，未知编号没有目标", () => {
    const model = new ScreenModel(
      publish([
        {
          text: "a b",
          links: [
            { x: 0, xEnd: 0, uri: "https://a.example/" },
            { x: 2, xEnd: 2, uri: "https://b.example/" },
          ],
        },
      ]),
    );
    const line = model.getLine(0) ?? [];
    const [a, b] = [line[0]?.hyperlink_id ?? 0, line[2]?.hyperlink_id ?? 0];
    expect(a).not.toBe(b);
    expect(model.hyperlinkUri(a)).toBe("https://a.example/");
    expect(model.hyperlinkUri(b)).toBe("https://b.example/");
    expect(model.hyperlinkUri(99)).toBeUndefined();
  });
});

describe("ScreenModel on-demand row reads (ADR-0047 decision 4)", () => {
  function frameOf(lines: readonly string[]) {
    const cells = new Uint32Array(COLS * ROWS * CELL_WORDS);
    lines.forEach((line, y) =>
      Array.from(line).forEach((char, x) => {
        cells[(y * COLS + x) * CELL_WORDS] = char.codePointAt(0) ?? 0;
      }),
    );
    const info = new Uint32Array(INFO_WORDS);
    info[INFO.cols] = COLS;
    info[INFO.rows] = ROWS;
    return {
      cols: COLS,
      rows: ROWS,
      info,
      cells,
      extras: new Uint32Array(ROWS * EXTRA_WORDS),
      dirty: new Uint8Array(ROWS).fill(1),
    };
  }
  const text = (cells: readonly { codepoint: number }[] | null) =>
    (cells ?? [])
      .map((cell) => (cell.codepoint ? String.fromCodePoint(cell.codepoint) : " "))
      .join("")
      .trimEnd();

  it("reads selection, link, and screen-reader rows from the current shared screen", () => {
    const writer = new ScreenWriter(COLS, ROWS);
    writer.publish(frameOf(["old top", "old bottom"]), "");
    const model = new ScreenModel(writer.buffer);
    expect(text(model.getLine(0))).toBe("old top");
    writer.publish(frameOf(["new top", "new bottom"]), "");
    expect(text(model.getLine(1))).toBe("new bottom");
    expect(model.getGraphemeString(0, 0)).toBe("n");
    expect(model.screenText()).toEqual(["new top", "new bottom"]);
  });

  it("reports which rows changed since the last sync", () => {
    const writer = new ScreenWriter(COLS, ROWS);
    writer.publish(frameOf(["a", "b"]), "");
    const model = new ScreenModel(writer.buffer);
    model.sync();
    model.clearDirty();
    expect(model.sync()).toBe(false);
    const next = frameOf(["a", "B"]);
    next.dirty = new Uint8Array([0, 1]);
    writer.publish(next, "");
    expect(model.sync()).toBe(true);
    expect([model.isRowDirty(0), model.isRowDirty(1)]).toEqual([false, true]);
  });
});
