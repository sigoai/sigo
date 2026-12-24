import { readFileSync } from "node:fs";

import {
  CELL_WORDS,
  EXTRA_WORDS,
  INFO,
  KEY_FLAGS,
  STYLE,
  WIDTH,
  cellWidth,
  decodeColor,
  decodeExtras,
  decodePlacements,
  modeBit,
  type TrackedMode,
} from "@sigo/terminal-vt/layout";
import { beforeAll, describe, expect, it, vi } from "vitest";

import {
  BACKGROUND_SCROLLBACK_BYTES,
  BACKGROUND_SCROLLBACK_LINES,
  RECENT_SCROLLBACK_BYTES,
  RECENT_SCROLLBACK_LINES,
  VtRuntime,
  createVtRuntime,
  frameCursor,
  packedLines,
  type VtTerminal,
} from "./parser.ts";

// Expected values are known literals from VT specs (sequences -> expected modes, flags, events), not derived from the implementation.
const encoder = new TextEncoder();
let runtime: VtRuntime;

function loadVtModule(): Promise<WebAssembly.Module> {
  return WebAssembly.compile(readFileSync(new URL("../wasm/ghostty-vt.wasm", import.meta.url)));
}

function frameMode(info: Uint32Array, mode: TrackedMode): boolean {
  return ((info[INFO.modes] ?? 0) & modeBit(mode)) !== 0;
}

function terminal(cols = 80, rows = 24, scrollback = RECENT_SCROLLBACK_LINES): VtTerminal {
  return runtime.createTerminal(cols, rows, scrollback);
}

function feed(vt: VtTerminal, text: string) {
  vt.write(encoder.encode(text));
}

function screenLines(vt: VtTerminal): string[] {
  const frame = vt.capture(true);
  return packedLines(frame.cells, frame.extras, frame.cols, frame.rows);
}

describe("libghostty-vt in wasm", () => {
  beforeAll(async () => {
    runtime = await createVtRuntime(await loadVtModule());
  });

  it("reports bracketed paste, SGR mouse and cursor visibility modes", () => {
    const vt = terminal();
    let info = vt.capture().info;
    expect([
      frameMode(info, 2004),
      frameMode(info, 1000),
      frameMode(info, 1006),
      frameMode(info, 25),
    ]).toEqual([false, false, false, true]);
    feed(vt, "\x1b[?2004h\x1b[?1000h\x1b[?1006h\x1b[?25l");
    info = vt.capture().info;
    expect([
      frameMode(info, 2004),
      frameMode(info, 1000),
      frameMode(info, 1006),
      frameMode(info, 25),
    ]).toEqual([true, true, true, false]);
    expect(frameCursor(info).visible).toBe(false);
    feed(vt, "\x1b[?2004l");
    expect(frameMode(vt.capture().info, 2004)).toBe(false);
    vt.free();
  });

  it("reports the other key encoding state: modifyOtherKeys 2, DECBKM, and 1035/1036 on by default", () => {
    const vt = terminal();
    let info = vt.capture().info;
    expect(info[INFO.keyFlags]! & KEY_FLAGS.modifyOtherKeys2).toBe(0);
    expect([frameMode(info, 67), frameMode(info, 1035), frameMode(info, 1036)]).toEqual([
      false,
      true,
      true,
    ]);
    feed(vt, "\x1b[>4;2m\x1b[?67h\x1b[?1036l");
    info = vt.capture().info;
    expect(info[INFO.keyFlags]! & KEY_FLAGS.modifyOtherKeys2).toBe(KEY_FLAGS.modifyOtherKeys2);
    expect([frameMode(info, 67), frameMode(info, 1036)]).toEqual([true, false]);
    feed(vt, "\x1b[>4m");
    expect(vt.capture().info[INFO.keyFlags]! & KEY_FLAGS.modifyOtherKeys2).toBe(0);
    vt.free();
  });

  it("reports alternate scroll (DEC 1007), which is on until a program turns it off", () => {
    const vt = terminal();
    expect(frameMode(vt.capture().info, 1007)).toBe(true);
    feed(vt, "\x1b[?1007l");
    expect(frameMode(vt.capture().info, 1007)).toBe(false);
    feed(vt, "\x1b[?1007h");
    expect(frameMode(vt.capture().info, 1007)).toBe(true);
    vt.free();
  });

  it("reports kitty keyboard flags as a stack", () => {
    const vt = terminal();
    expect(vt.capture().info[INFO.kitty]).toBe(0);
    feed(vt, "\x1b[>11u");
    expect(vt.capture().info[INFO.kitty]).toBe(11);
    feed(vt, "\x1b[>1u");
    expect(vt.capture().info[INFO.kitty]).toBe(1);
    feed(vt, "\x1b[<u");
    expect(vt.capture().info[INFO.kitty]).toBe(11);
    vt.free();
  });

  it("packs OSC 8 links with their cell ranges", () => {
    const vt = terminal();
    feed(
      vt,
      "see \x1b]8;;https://sigo.example/doc\x1b\\docs\x1b]8;;\x1b\\ and \x1b]8;id=a;file:///tmp/x\x07x\x1b]8;;\x07",
    );
    const frame = vt.capture(true);
    const row = decodeExtras(frame.extras, 0);
    expect(row.links).toEqual([
      { x: 4, xEnd: 7, uri: "https://sigo.example/doc" },
      { x: 13, xEnd: 13, uri: "file:///tmp/x" },
    ]);
    expect((frame.cells[4 * CELL_WORDS + 3] ?? 0) & STYLE.hyperlink).not.toBe(0);
    expect((frame.cells[8 * CELL_WORDS + 3] ?? 0) & STYLE.hyperlink).toBe(0);
    vt.free();
  });

  it("keeps each printed cell's directory across scrolling and reflow", () => {
    const vt = runtime.createTerminal(20, 3, RECENT_SCROLLBACK_LINES, true);
    feed(vt, "unknown\r\n\x1b]7;file:///a\x1b");
    feed(vt, "\\src/one two.txt\r\n\x1b]7;file:///b\x07src/one two.txt\r\n");
    vt.resize(8, 3);
    const frame = vt.capture(true);
    const history = vt.history(0, frame.info[INFO.scrollback] ?? 0);
    expect(decodeExtras(history.extras, 0).directories).toEqual([]);
    expect(decodeExtras(history.extras, EXTRA_WORDS).directories).toEqual([
      { x: 0, xEnd: 7, uri: "file:///a" },
    ]);
    expect(decodeExtras(history.extras, EXTRA_WORDS * 2).directories).toEqual([
      { x: 0, xEnd: 6, uri: "file:///a" },
    ]);
    expect(decodeExtras(frame.extras, 0).directories).toEqual([
      { x: 0, xEnd: 7, uri: "file:///b" },
    ]);
    vt.free();
  });

  it("leaves repaint output unmarked and preserves OSC 8 independently", () => {
    const vt = runtime.createTerminal(80, 3, RECENT_SCROLLBACK_LINES, true);
    feed(
      vt,
      "\x1b]7;file:///before\x07before" +
        "\x1b]8;;https://example.test\x07link\x1b]8;;\x07end" +
        "\r\n\x18\x1b[!punknown\x1b]7;file:///after\x00\x1b\\after",
    );
    const frame = vt.capture(true);
    expect(decodeExtras(frame.extras).links).toEqual([
      { x: 6, xEnd: 9, uri: "https://example.test" },
    ]);
    expect(decodeExtras(frame.extras).directories).toEqual([
      { x: 0, xEnd: 5, uri: "file:///before" },
      { x: 10, xEnd: 12, uri: "file:///before" },
    ]);
    expect(decodeExtras(frame.extras, EXTRA_WORDS).directories).toEqual([
      { x: 7, xEnd: 11, uri: "file:///after" },
    ]);
    vt.free();
  });

  it("keeps graphemes and OSC 8 when directory records exceed the row budget", () => {
    const vt = runtime.createTerminal(80, 3, RECENT_SCROLLBACK_LINES, true);
    feed(
      vt,
      `\x1b]7;file:///${"a".repeat(980)}\x07a` +
        `\x1b]7;file:///${"b".repeat(980)}\x07b` +
        "\x1b]8;;https://example.test\x07c\u0301\x1b]8;;\x07",
    );
    const row = decodeExtras(vt.capture(true).extras);
    expect(row.graphemes.get(2)).toEqual([0x301]);
    expect(row.links).toEqual([{ x: 2, xEnd: 2, uri: "https://example.test" }]);
    expect(row.directories).toEqual([]);
    expect(row.truncated).toBe(false);
    vt.free();
  });

  it("reports OSC 52 writes and never answers reads", () => {
    const vt = terminal();
    feed(vt, "\x1b]52;c;aGVsbG8g5Lit5paH\x07\x1b]52;p;cHJpbWFyeQ==\x1b\\\x1b]52;c;?\x07");
    vt.capture();
    expect(vt.takeEvents()).toEqual([
      { kind: "clipboard", target: "standard", text: "hello 中文" },
      { kind: "clipboard", target: "primary", text: "primary" },
    ]);
    expect(vt.takeEvents()).toEqual([]);
    vt.free();
  });

  it("reports titles and bells", () => {
    const vt = terminal();
    feed(vt, "\x1b]2;构建中\x07\x07\x1b]0;done\x1b\\");
    expect(vt.takeEvents()).toEqual([
      { kind: "title", title: "构建中" },
      { kind: "bell" },
      { kind: "title", title: "done" },
    ]);
    expect(vt.title).toBe("done");
    vt.free();
  });

  it("drops answers to DA and DSR without events or screen changes", () => {
    const vt = terminal();
    feed(vt, "a\x1b[c\x1b[6n\x1b[>c\x1b]10;?\x07b");
    expect(vt.takeEvents()).toEqual([]);
    expect(screenLines(vt)[0]).toBe("ab");
    vt.free();
  });

  it("feeds each byte of a CSI split across three writes exactly once", () => {
    const vt = terminal();
    // CHA 10 moves to column 10, so X lands after 9 blanks; re-fed parameter bytes would read as CHA 110 instead.
    for (const chunk of ["\x1b[", "1", "0GX"]) feed(vt, chunk);
    expect(screenLines(vt)[0]).toBe(`${" ".repeat(9)}X`);
    vt.free();
  });

  it("searches the screen and history in full coordinates, with a case option", () => {
    const vt = terminal(40, 5);
    feed(
      vt,
      "Foo one\r\nfoo two\r\nnothing\r\nFOO three\r\nx\r\ny\r\nz\r\nfoo\x1b[1;31mbar\x1b[0m",
    );
    // 8 lines written into a 5-row screen: first 3 lines entered scrollback; full coordinates still start at the oldest line.
    const insensitive = vt.search("foo");
    expect(insensitive.total).toBe(4);
    expect(insensitive.matches.map((match) => [match.start, match.end])).toEqual([
      [
        { x: 0, y: 7 },
        { x: 2, y: 7 },
      ],
      [
        { x: 0, y: 3 },
        { x: 2, y: 3 },
      ],
      [
        { x: 0, y: 1 },
        { x: 2, y: 1 },
      ],
      [
        { x: 0, y: 0 },
        { x: 2, y: 0 },
      ],
    ]);
    const sensitive = vt.search("foo", { caseSensitive: true });
    expect(sensitive.total).toBe(2);
    expect(sensitive.matches.map((match) => match.start.y)).toEqual([7, 1]);
    expect(vt.search("FOO", { caseSensitive: true }).matches.map((match) => match.start.y)).toEqual(
      [3],
    );
    expect(vt.search("foobar").total).toBe(1);
    expect(vt.search("foo", { limit: 2 }).matches).toHaveLength(2);
    expect(vt.search("")).toEqual({ total: 0, matches: [] });
    vt.free();
  });

  it("packs wide characters, graphemes, color sources and styles", () => {
    const vt = terminal();
    feed(
      vt,
      "终é\x1b[1;3;31mR\x1b[0m\x1b[38;5;200mP\x1b[38;2;1;2;3;48;2;4;5;6mT\x1b[0m\x1b[44m\x1b[K",
    );
    const frame = vt.capture(true);
    const cell = (x: number, word: number) => frame.cells[x * CELL_WORDS + word] ?? 0;
    expect(String.fromCodePoint(cell(0, 0))).toBe("终");
    expect(cellWidth(cell(0, 3))).toBe(WIDTH.wide);
    expect(cellWidth(cell(1, 3))).toBe(WIDTH.spacerTail);
    expect(String.fromCodePoint(cell(2, 0))).toBe("e");
    expect(decodeExtras(frame.extras, 0).graphemes.get(2)).toEqual([0x301]);
    expect(cell(3, 3) & (STYLE.bold | STYLE.italic)).toBe(STYLE.bold | STYLE.italic);
    expect(decodeColor(cell(3, 1))).toEqual({ kind: "palette", index: 1 });
    expect(decodeColor(cell(4, 1))).toEqual({ kind: "palette", index: 200 });
    expect(decodeColor(cell(5, 1))).toEqual({ kind: "rgb", rgb: 0x010203 });
    expect(decodeColor(cell(5, 2))).toEqual({ kind: "rgb", rgb: 0x040506 });
    expect(decodeColor(cell(6, 1))).toEqual({ kind: "default" });
    // Erasing with background color: the erased cells' background color is stored in the cell data.
    expect(decodeColor(cell(10, 2))).toEqual({ kind: "palette", index: 4 });
    expect(packedLines(frame.cells, frame.extras, frame.cols, 1)).toEqual(["终e\u0301RPT"]);
    vt.free();
  });

  it("packs only changed rows", () => {
    const vt = terminal(20, 6);
    feed(vt, "a\r\nb\r\nc");
    vt.capture(true);
    feed(vt, "\x1b[2;1HB");
    const frame = vt.capture();
    // Row 2 was modified and row 3 lost the cursor, so both are dirty; other rows remain clean.
    expect(Array.from(frame.dirty)).toEqual([0, 1, 1, 0, 0, 0]);
    expect(packedLines(frame.cells, frame.extras, 20, 6)[1]).toBe("B");
    expect(vt.capture().dirtyRows).toBe(0);
    vt.free();
  });

  it("takes copies of the changed rows only, and of every row when asked", () => {
    const vt = terminal(4, 3);
    feed(vt, "a\r\nb\r\nc");
    expect(Array.from(vt.takeScreen(true).rows)).toEqual([0, 1, 2]);
    feed(vt, "\x1b[1;1HA");
    const update = vt.takeScreen();
    // The cursor left row 2.
    expect(Array.from(update.rows)).toEqual([0, 2]);
    feed(vt, "\x1b[1;1HZ");
    vt.capture(true);
    expect(packedLines(update.cells, update.extras, 4, 2)).toEqual(["A", "c"]);
    expect(vt.takeScreen().rows).toHaveLength(0);
    vt.free();
  });

  it("retains 2000 lines for background terminals within the 2 MB byte cap and trims wider grids by bytes", () => {
    const narrow = terminal(80, 30, BACKGROUND_SCROLLBACK_LINES);
    let text = "";
    for (let line = 0; line < 6000; line += 1) text += `line ${line}\r\n`;
    feed(narrow, text);
    const narrowScrollback = narrow.capture().info[INFO.scrollback] ?? 0;
    expect(narrowScrollback).toBeGreaterThanOrEqual(2000);
    expect(narrowScrollback).toBeLessThan(3000);
    narrow.free();

    // At 110 columns, 6 standard pages (~2.36 MB) exceed the 2 MB byte cap, so PageList caps at 5 pages (~1.97 MB).
    const wide = terminal(110, 30, BACKGROUND_SCROLLBACK_LINES);
    feed(wide, text);
    const wideScrollback = wide.capture().info[INFO.scrollback] ?? 0;
    expect(wideScrollback).toBeGreaterThan(1400);
    expect(wideScrollback).toBeLessThan(2000);
    wide.free();
  });

  it("retains 10000 contiguous history lines at 110 columns within the 10 MB recent byte cap", () => {
    const vt = terminal(110, 30, RECENT_SCROLLBACK_LINES);
    let text = "";
    // Fill 100 columns of colored text per line; the default byte limit would retain only a few hundred lines.
    for (let line = 0; line < 12000; line += 1)
      text += `\x1b[3${line % 8}m${String(line).padStart(6, "0")} ${"x".repeat(93)}\x1b[0m\r\n`;
    feed(vt, text);
    const frame = vt.capture(true);
    const screenTop = packedLines(frame.cells, frame.extras, 110, 1)[0];
    const scrollback = frame.info[INFO.scrollback] ?? 0;
    expect(scrollback).toBeGreaterThanOrEqual(10000);
    const history = vt.history(scrollback - 10000, 10000);
    expect(history.rows).toBe(10000);
    const lines = packedLines(history.cells, history.extras, history.cols, history.rows);
    const numbers = lines.map((line) => Number(line.slice(0, 6)));
    // The last scrollback line is directly above the first screen row, decrementing upward.
    expect(numbers.at(-1)).toBe(Number(screenTop?.slice(0, 6)) - 1);
    expect(
      numbers.every((value, index) => index === 0 || value === (numbers[index - 1] ?? 0) + 1),
    ).toBe(true);
    expect(history.cells.length).toBe(10000 * 110 * CELL_WORDS);
    expect(history.extras.length).toBe(10000 * EXTRA_WORDS);
    vt.free();
  });

  it("keeps dirty screen rows when history is read", () => {
    const vt = terminal(20, 4);
    feed(vt, "1\r\n2\r\n3\r\n4\r\n5\r\n6");
    vt.capture(true);
    feed(vt, "\x1b[1;1HX");
    vt.history(0, 2);
    // Reading scrollback uses a separate render_state, preserving dirty screen rows for the next screen capture.
    const frame = vt.capture();
    expect(frame.dirty[0]).toBe(1);
    expect(packedLines(frame.cells, frame.extras, 20, 4)[0]).toBe("X");
    vt.free();
  });

  it("enforces dual line and byte scrollback caps under rich 24-bit SGR and CJK floods without unbounded wasm memory growth", () => {
    expect(RECENT_SCROLLBACK_BYTES).toBe(10_000_000);
    expect(BACKGROUND_SCROLLBACK_BYTES).toBe(2_000_000);

    // Build a deterministic rich 24-bit SGR + CJK chunk (~520 bytes per line across 8 distinct RGB spans per line,
    // >128 unique styles every 17 lines so pages consume style metadata rapidly and hit the byte cap well before the line cap).
    const richBatch = (startLine: number, lineCount: number): Uint8Array => {
      let out = "";
      for (let i = 0; i < lineCount; i += 1) {
        const line = startLine + i;
        out += `${String(line).padStart(7, "0")} `;
        for (let seg = 0; seg < 8; seg += 1) {
          const v = line * 8 + seg;
          const r = (v * 37) & 0xff;
          const g = (v * 73) & 0xff;
          const b = (v * 139) & 0xff;
          out += `\x1b[1;38;2;${r};${g};${b};48;2;${b};${r};${g}m终端宽字${seg}`;
        }
        out += "\x1b[0m\r\n";
      }
      return encoder.encode(out);
    };

    const recent = runtime.createTerminal(120, 24, RECENT_SCROLLBACK_LINES);
    const background = runtime.createTerminal(120, 24, BACKGROUND_SCROLLBACK_LINES);

    // Feed >12 MB per cycle across 3 cycles (>36 MB total VT stream) into both recent (10 MB cap) and background (2 MB cap).
    const linesPerCycle = 24_000;
    let lineCursor = 0;
    let memoryAfterWarmCycle = 0;

    for (let cycle = 0; cycle < 3; cycle += 1) {
      for (let step = 0; step < linesPerCycle; step += 1000) {
        const chunk = richBatch(lineCursor, 1000);
        recent.write(chunk);
        background.write(chunk);
        lineCursor += 1000;
      }
      recent.capture();
      background.capture();
      if (cycle === 0) memoryAfterWarmCycle = runtime.memoryBytes;
    }

    const recentFrame = recent.capture(true);
    const bgFrame = background.capture(true);
    const recentScrollback = recentFrame.info[INFO.scrollback] ?? 0;
    const bgScrollback = bgFrame.info[INFO.scrollback] ?? 0;

    // Under rich 24-bit SGR + CJK styles, the 10 MB and 2 MB byte caps trim scrollback strictly below the 10,000 / 2,000 line caps.
    expect(recentScrollback).toBeGreaterThan(0);
    expect(recentScrollback).toBeLessThan(RECENT_SCROLLBACK_LINES);
    expect(bgScrollback).toBeGreaterThan(0);
    expect(bgScrollback).toBeLessThan(BACKGROUND_SCROLLBACK_LINES);
    expect(recentScrollback).toBeGreaterThan(bgScrollback * 3);

    // Wasm linear memory converges after the first full cycle instead of growing across cycles 2 and 3.
    expect(runtime.memoryBytes).toBe(memoryAfterWarmCycle);

    // Downgrading recent -> background trims retained scrollback immediately to match the background byte cap.
    recent.setScrollback(BACKGROUND_SCROLLBACK_LINES, BACKGROUND_SCROLLBACK_BYTES);
    const downgradedScrollback = recent.capture().info[INFO.scrollback] ?? 0;
    expect(downgradedScrollback).toBe(bgScrollback);

    // Zeroing scrollback clears retained history completely.
    recent.setScrollback(0, 0);
    expect(recent.capture().info[INFO.scrollback]).toBe(0);

    recent.free();
    background.free();
  });

  it("lazily allocates history RenderState on first scrollback read while keeping screen, cursor, modes, search, kitty graphics, and destroy leak-free", async () => {
    const isolated = await createVtRuntime(await loadVtModule());
    const vt = isolated.createTerminal(60, 4, RECENT_SCROLLBACK_LINES);
    vt.setCellSize(10, 20);
    expect(vt.hasHistoryState).toBe(false);

    // Empty or out-of-bounds history reads before any scrollback exists do not allocate history state.
    expect(vt.history(0, 0).rows).toBe(0);
    expect(vt.history(0, 5).rows).toBe(0);
    expect(vt.hasHistoryState).toBe(false);

    // Feed 3 scrollback lines with 24-bit SGR + CJK, plus active screen lines, DEC modes, cursor positioning, and a Kitty 2x1 RGBA image.
    const rgba2x1 = Buffer.from([255, 16, 32, 255, 0, 200, 100, 255]).toString("base64");
    vt.write(
      encoder.encode(
        "\x1b[1;38;2;12;34;56m历史零 终端\x1b[0m\r\n" +
          "\x1b[3;38;2;90;80;70mhistory-one Needle\x1b[0m\r\n" +
          "history-two\r\n" +
          "screen-top\r\n" +
          "screen-mid Needle\r\n" +
          "screen-low\r\n" +
          "\x1b[?2004h\x1b[>5u" +
          `\x1b_Ga=T,C=1,f=32,s=2,v=1,i=42,q=2;${rgba2x1}\x1b\\` +
          "tail",
      ),
    );

    // Screen capture, cursor, modes, Kitty placement + pixels, and full search all work before history RenderState exists.
    const frame = vt.capture(true);
    expect(vt.hasHistoryState).toBe(false);
    expect(frame.info[INFO.scrollback]).toBe(3);
    expect(packedLines(frame.cells, frame.extras, frame.cols, frame.rows)).toEqual([
      "screen-top",
      "screen-mid Needle",
      "screen-low",
      "tail",
    ]);
    expect(frameCursor(frame.info)).toMatchObject({ x: 4, y: 3, visible: true, inViewport: true });
    expect(frameMode(frame.info, 2004)).toBe(true);
    expect(frame.info[INFO.kitty]).toBe(5);

    const placed = decodePlacements(frame.placements, frame.info[INFO.placements] ?? 0);
    expect(placed).toHaveLength(1);
    expect(placed[0]?.image).toBe(42);
    expect(Array.from(vt.image(42)?.rgba ?? [])).toEqual([255, 16, 32, 255, 0, 200, 100, 255]);

    const search = vt.search("needle");
    expect(search.total).toBe(2);
    expect(search.matches.map((m) => m.start.y)).toEqual([4, 1]);
    expect(vt.hasHistoryState).toBe(false);

    // Zero-count history read even when scrollback > 0 still does not allocate history state.
    expect(vt.history(0, 0).rows).toBe(0);
    expect(vt.hasHistoryState).toBe(false);

    // Mark row 0 on screen dirty before the first lazy history read to verify dirty rows are preserved.
    vt.write(encoder.encode("\x1b[1;1HSCREEN-TOP"));
    const hist = vt.history(0, 3);
    expect(vt.hasHistoryState).toBe(true);
    expect(hist.rows).toBe(3);
    expect(packedLines(hist.cells, hist.extras, hist.cols, hist.rows)).toEqual([
      "历史零 终端",
      "history-one Needle",
      "history-two",
    ]);
    expect((hist.cells[3] ?? 0) & STYLE.bold).toBe(STYLE.bold);
    expect(decodeColor(hist.cells[1] ?? 0)).toEqual({ kind: "rgb", rgb: 0x0c2238 });
    expect((hist.cells[hist.cols * CELL_WORDS + 3] ?? 0) & STYLE.italic).toBe(STYLE.italic);
    expect(decodeColor(hist.cells[hist.cols * CELL_WORDS + 1] ?? 0)).toEqual({
      kind: "rgb",
      rgb: 0x5a5046,
    });

    // Screen dirty row survived the first lazy history allocation and viewport scroll.
    const nextFrame = vt.capture();
    expect(nextFrame.dirty[0]).toBe(1);
    expect(packedLines(nextFrame.cells, nextFrame.extras, nextFrame.cols, nextFrame.rows)[0]).toBe(
      "SCREEN-TOP",
    );

    // Tier switches and free work cleanly whether history state was initialized or never initialized.
    vt.setScrollback(BACKGROUND_SCROLLBACK_LINES, BACKGROUND_SCROLLBACK_BYTES);
    vt.setScrollback(RECENT_SCROLLBACK_LINES, RECENT_SCROLLBACK_BYTES);
    vt.free();

    // Repeated create + destroy cycles both without and with history allocation converge wasm linear memory with zero leaks.
    const runScreenOnlyCycle = () => {
      const t = isolated.createTerminal(80, 10, BACKGROUND_SCROLLBACK_LINES);
      t.write(encoder.encode("line\r\n".repeat(30)));
      t.capture();
      expect(t.hasHistoryState).toBe(false);
      t.free();
    };
    const runHistoryReadCycle = () => {
      const t = isolated.createTerminal(80, 10, BACKGROUND_SCROLLBACK_LINES);
      t.write(encoder.encode("line\r\n".repeat(30)));
      t.capture();
      expect(t.history(0, 5).rows).toBe(5);
      expect(t.hasHistoryState).toBe(true);
      t.free();
    };
    for (let i = 0; i < 10; i += 1) {
      runScreenOnlyCycle();
      runHistoryReadCycle();
    }
    const baselineBytes = isolated.memoryBytes;
    for (let i = 0; i < 40; i += 1) {
      runScreenOnlyCycle();
      runHistoryReadCycle();
    }
    expect(isolated.memoryBytes).toBe(baselineBytes);
  });

  it("marks INFO.scrollbackTrimmed when byte or line scrollback caps evict pages without allocating history state, and clears on CSI 3 J", () => {
    // 124 columns x 40 rows matches standalone terminal page width where the 10 MB recent byte cap (~25 pages)
    // evicts oldest pages around ~9,000 scrollback rows before reaching the 10,000-line cap.
    const vt = runtime.createTerminal(124, 40, RECENT_SCROLLBACK_LINES);

    let initial = "";
    for (let i = 0; i < 2700; i += 1) {
      initial += `flood ${String(i).padStart(8, "0")} ${"x".repeat(60)}\r\n`;
    }
    feed(vt, initial);
    const untrimmed = vt.capture();
    expect(untrimmed.info[INFO.scrollback]).toBeGreaterThan(2600);
    expect(untrimmed.info[INFO.scrollback]).toBeLessThan(RECENT_SCROLLBACK_LINES);
    expect(untrimmed.info[INFO.scrollbackTrimmed]).toBe(0);
    expect(vt.hasHistoryState).toBe(false);

    // Wide resize reflow reduces scrollback rows without trimming and must not set scrollbackTrimmed.
    vt.resize(180, 40);
    expect(vt.capture().info[INFO.scrollbackTrimmed]).toBe(0);
    vt.resize(124, 40);

    // Alternate screen temporarily reports 0 scrollback rows without losing or falsifying primary scrollback state.
    feed(vt, "\x1b[?1049hhello-alt\x1b[?1049l");
    expect(vt.capture().info[INFO.scrollbackTrimmed]).toBe(0);

    // Flood past the 10 MB byte cap at 124 columns (12,000 additional lines); retained rows stay < 10,000 while trimmed becomes 1.
    let flood = "";
    for (let i = 2700; i < 15000; i += 1) {
      flood += `flood ${String(i).padStart(8, "0")} ${"x".repeat(60)}\r\n`;
    }
    feed(vt, flood);
    const byteTrimmed = vt.capture();
    expect(byteTrimmed.info[INFO.scrollback]).toBeLessThan(RECENT_SCROLLBACK_LINES);
    expect(byteTrimmed.info[INFO.scrollbackTrimmed]).toBe(1);
    expect(vt.hasHistoryState).toBe(false);

    // Alternate screen preserves the primary screen's trimmed flag across enter/leave.
    feed(vt, "\x1b[?1049halt\x1b[?1049l");
    expect(vt.capture().info[INFO.scrollbackTrimmed]).toBe(1);

    // Explicit CSI 3 J scrollback clear followed by new lines in the same write resets trimmed back to 0.
    feed(vt, `\x1b[3J${"fresh line\r\n".repeat(120)}`);
    const afterClear = vt.capture();
    expect(afterClear.info[INFO.scrollback]).toBeGreaterThan(50);
    expect(afterClear.info[INFO.scrollbackTrimmed]).toBe(0);

    vt.free();
  });

  it("natively tracks INFO.scrollbackTrimmed across rich 24-bit SGR + CJK byte-cap evictions, setScrollback, split CSI 3 J, and RIS with zero capture calls during write", async () => {
    const module = await loadVtModule();
    const rawInstance = await WebAssembly.instantiate(module, {});
    const rawExports = rawInstance.exports;
    const originalCapture = rawExports.sigo_vt_capture as (term: number, full: number) => number;
    const captureSpy = vi.fn(originalCapture);
    const instrumentedInstance = {
      exports: {
        ...rawExports,
        sigo_vt_capture: captureSpy,
      },
    } as unknown as WebAssembly.Instance;

    const instrumented = new VtRuntime(instrumentedInstance);
    const richSgrCjkChunk = (startLine: number, count: number): Uint8Array => {
      let out = "";
      for (let i = 0; i < count; i += 1) {
        const line = startLine + i;
        out += `L${String(line).padStart(6, "0")} `;
        for (let seg = 0; seg < 8; seg += 1) {
          const seed = line * 8 + seg;
          const r = (seed * 41) & 0xff;
          const g = (seed * 83) & 0xff;
          const b = (seed * 157) & 0xff;
          out += `\x1b[1;38;2;${r};${g};${b};48;2;${b};${r};${g}m终端宽字日本語${seg}`;
        }
        out += "\x1b[0m\r\n";
      }
      return encoder.encode(out);
    };

    // 1. Background tier (2,000 lines / 2 MB): rich 24-bit SGR + CJK hits 2 MB byte cap well below 2,000 lines with 0 extra sigo_vt_capture calls.
    const bg = instrumented.createTerminal(120, 24, BACKGROUND_SCROLLBACK_LINES);
    captureSpy.mockClear();
    for (let cursor = 0; cursor < 3000; cursor += 500) {
      bg.write(richSgrCjkChunk(cursor, 500));
    }
    expect(captureSpy).toHaveBeenCalledTimes(0);
    expect(bg.hasHistoryState).toBe(false);

    const bgFrame = bg.capture();
    expect(captureSpy).toHaveBeenCalledTimes(1);
    const bgScrollback = bgFrame.info[INFO.scrollback] ?? 0;
    expect(bgScrollback).toBeGreaterThan(0);
    expect(bgScrollback).toBeLessThan(BACKGROUND_SCROLLBACK_LINES);
    expect(bgFrame.info[INFO.scrollbackTrimmed]).toBe(1);
    expect(bg.hasHistoryState).toBe(false);

    // Split CSI 3 J across two write() calls resets scrollbackTrimmed to 0 with 0 extra captures.
    captureSpy.mockClear();
    bg.write(encoder.encode("\x1b[3"));
    bg.write(encoder.encode(`J${"after-split-clear\r\n".repeat(60)}`));
    expect(captureSpy).toHaveBeenCalledTimes(0);
    const afterSplitClear = bg.capture();
    expect(afterSplitClear.info[INFO.scrollback]).toBeGreaterThan(30);
    expect(afterSplitClear.info[INFO.scrollbackTrimmed]).toBe(0);

    // Re-flooding past 2 MB re-sets scrollbackTrimmed to 1, and RIS (\x1bc) resets it back to 0.
    for (let cursor = 0; cursor < 3000; cursor += 500) {
      bg.write(richSgrCjkChunk(cursor, 500));
    }
    expect(bg.capture().info[INFO.scrollbackTrimmed]).toBe(1);
    captureSpy.mockClear();
    bg.write(encoder.encode("\x1b"));
    bg.write(encoder.encode(`c${"after-ris\r\n".repeat(60)}`));
    expect(captureSpy).toHaveBeenCalledTimes(0);
    const afterRis = bg.capture();
    expect(afterRis.info[INFO.scrollback]).toBeGreaterThan(30);
    expect(afterRis.info[INFO.scrollbackTrimmed]).toBe(0);
    bg.free();

    // 2. Recent tier (10,000 lines / 10 MB): untrimmed at ~1,500 rich lines (>2 MB, <10 MB), trimmed on setScrollback downgrade to 2 MB,
    // and trimmed below 10,000 lines when flooded past 10 MB.
    const recent = instrumented.createTerminal(120, 24, RECENT_SCROLLBACK_LINES);
    captureSpy.mockClear();
    for (let cursor = 0; cursor < 1500; cursor += 500) {
      recent.write(richSgrCjkChunk(cursor, 500));
    }
    expect(captureSpy).toHaveBeenCalledTimes(0);
    const midRecent = recent.capture();
    expect(midRecent.info[INFO.scrollback]).toBeGreaterThan(1400);
    expect(midRecent.info[INFO.scrollbackTrimmed]).toBe(0);

    // Downgrading recent -> background (2 MB) evicts oldest pages immediately in setScrollback with 0 extra captures.
    captureSpy.mockClear();
    recent.setScrollback(BACKGROUND_SCROLLBACK_LINES, BACKGROUND_SCROLLBACK_BYTES);
    expect(captureSpy).toHaveBeenCalledTimes(0);
    const downgraded = recent.capture();
    expect(downgraded.info[INFO.scrollback]).toBeLessThan(1400);
    expect(downgraded.info[INFO.scrollbackTrimmed]).toBe(1);

    // Reset and flood recent tier past 10 MB while staying strictly below 10,000 retained lines.
    recent.setScrollback(RECENT_SCROLLBACK_LINES, RECENT_SCROLLBACK_BYTES);
    recent.write(encoder.encode("\x1b[3J"));
    expect(recent.capture().info[INFO.scrollbackTrimmed]).toBe(0);
    captureSpy.mockClear();
    for (let cursor = 0; cursor < 16_000; cursor += 1000) {
      recent.write(richSgrCjkChunk(cursor, 1000));
    }
    expect(captureSpy).toHaveBeenCalledTimes(0);
    const recentFlooded = recent.capture();
    expect(recentFlooded.info[INFO.scrollback]).toBeGreaterThan(0);
    expect(recentFlooded.info[INFO.scrollback]).toBeLessThan(RECENT_SCROLLBACK_LINES);
    expect(recentFlooded.info[INFO.scrollbackTrimmed]).toBe(1);
    expect(recent.hasHistoryState).toBe(false);
    recent.free();
  });
});
