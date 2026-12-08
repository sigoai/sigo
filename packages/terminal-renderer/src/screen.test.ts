// SIGO-285: the renderer reads the parser worker's screen SAB directly (ADR-0028).
// The screen is manually published via @sigo/terminal-vt's ScreenWriter public format (bypassing VT parsing)
// to assert text rendered by the Rust renderer in the Worker; publishing another frame updates the screen without calling any renderer methods.
import { mountTerminalView } from "@sigo/terminal-view";
import { VtTestTerminal } from "@sigo/terminal-view/testing";
import { ScreenWriter, type PackedFrame } from "@sigo/terminal-vt/screen";
import { afterEach, beforeAll, describe, expect, test } from "vitest";

import {
  PROBE_APPEARANCE,
  createTestHost,
  loadProbeFonts,
  mountPane,
  nextFrames,
  prerequisites,
  shoot,
} from "./testing/panes.ts";
import type { Pane } from "./testing/panes.ts";
import { loadVt } from "./testing/vt.ts";

let skip: string | undefined;
const hosts: { dispose(): void }[] = [];
const panes: Pane[] = [];

beforeAll(async () => {
  skip = await prerequisites();
});

afterEach(() => {
  for (const pane of panes.splice(0)) pane.cleanup();
  for (const host of hosts.splice(0)) host.dispose();
});

const COLS = 6;
const ROWS = 2;

/** Build one screen frame: ASCII text per row, all rows marked dirty, cursor at (x, y). */
function frame(lines: readonly string[], cursor: [number, number]): PackedFrame {
  const cells = new Uint32Array(COLS * ROWS * 4);
  lines.forEach((line, y) => {
    for (let x = 0; x < line.length && x < COLS; x += 1)
      cells[(y * COLS + x) * 4] = line.codePointAt(x) ?? 0;
  });
  const info = new Uint32Array(32);
  info[0] = COLS;
  info[1] = ROWS;
  info[4] = cursor[0];
  info[5] = cursor[1];
  info[6] = 3; // In viewport and visible
  info[7] = 1; // Solid block
  return {
    cols: COLS,
    rows: ROWS,
    info,
    cells,
    extras: new Uint32Array(ROWS * 256),
    dirty: new Uint8Array(ROWS).fill(1),
  };
}

test("挂上屏幕 SAB 后画出其中的文字；写者再发布一帧，画面自己跟上", async (context) => {
  if (skip) context.skip(skip);
  const pane = await mountPane({ cols: COLS, rows: ROWS });
  panes.push(pane);
  const writer = new ScreenWriter(COLS, ROWS);
  writer.publish(frame(["hello", "sab"], [3, 1]), "");
  pane.renderer.attachScreen(writer.buffer);
  await expect.poll(() => pane.renderer.readText()).toBe("hello\nsab");

  writer.publish(frame(["hello", "sab ok"], [6, 1]), "");
  await expect.poll(() => pane.renderer.readText()).toBe("hello\nsab ok");
});

/** Underline styles (left in SIGO-288, drawn in SIGO-292): ghostty style bits 13-15: 1=single, 2=double, 3=curly, 4=dotted, 5=dashed. */
const UNDERLINES = { single: 1, double: 2, curly: 3, dotted: 4, dashed: 5 } as const;
const STYLE_CELLS = 4;

for (const backend of ["auto", "webgl2"] as const)
  test(`下划线按样式画：单线、双线、波浪、点线、虚线（${backend}）`, async (context) => {
    if (skip) context.skip(skip);
    const styles = Object.entries(UNDERLINES);
    const cols = styles.length * STYLE_CELLS;
    const host = createTestHost(backend);
    hosts.push(host);
    const pane = await mountPane({ cols, rows: 1, host });
    panes.push(pane);
    const cells = new Uint32Array(cols * 4);
    styles.forEach(([, code], index) => {
      for (let x = index * STYLE_CELLS; x < (index + 1) * STYLE_CELLS; x += 1)
        cells[x * 4 + 3] = 4 | (code << 13);
    });
    const info = new Uint32Array(32);
    info[0] = cols;
    info[1] = 1;
    const writer = new ScreenWriter(cols, 1);
    writer.publish(
      {
        cols,
        rows: 1,
        info,
        cells,
        extras: new Uint32Array(256),
        dirty: new Uint8Array(1).fill(1),
      },
      "",
    );
    pane.renderer.attachScreen(writer.buffer);
    await expect.poll(() => pane.renderer.readText()).toBe("");
    await pane.settle();

    const viewport = pane.host.querySelector("canvas") ?? pane.host;
    // WebKit: timing of when a Worker-transferred canvas appears on screen after GPU completion is non-deterministic
    // (the first screenshot of a new canvas is often blank), so poll until underlines appear before measuring.
    const inked = (image: Awaited<ReturnType<typeof shoot>>) =>
      image.data.some(
        (value, at) => at % 4 < 3 && Math.abs(value - (image.data[at % 4] ?? 0)) > 40,
      );
    await expect.poll(async () => inked(await shoot(viewport))).toBe(true);
    const shot = await shoot(viewport);
    const background = shot.data.slice(0, 3);
    const ink = (x: number, y: number) => {
      const at = (y * shot.width + x) * 4;
      return [0, 1, 2].some((c) => Math.abs((shot.data[at + c] ?? 0) - (background[c] ?? 0)) > 40);
    };
    const cellWidth = shot.width / cols;
    /** Measure per style segment: inked pixel rows (adjacent rows merged into bands), top inked row per column, and ratio of inked columns. */
    const measure = (index: number) => {
      const x0 = Math.ceil(index * STYLE_CELLS * cellWidth) + 1;
      const x1 = Math.floor((index + 1) * STYLE_CELLS * cellWidth) - 1;
      const rows = new Set<number>();
      const tops = new Set<number>();
      let inkedColumns = 0;
      for (let x = x0; x < x1; x += 1) {
        let top: number | undefined;
        for (let y = 0; y < shot.height; y += 1)
          if (ink(x, y)) {
            rows.add(y);
            top ??= y;
          }
        if (top !== undefined) {
          inkedColumns += 1;
          tops.add(top);
        }
      }
      const sorted = [...rows].sort((a, b) => a - b);
      const bands = sorted.filter((y, i) => i === 0 || y !== (sorted[i - 1] ?? 0) + 1).length;
      return { bands, tops: tops.size, coverage: inkedColumns / (x1 - x0) };
    };
    const [single, double, curly, dotted, dashed] = styles.map((_, index) => measure(index));
    // Single: one continuous band.
    expect(single).toMatchObject({ bands: 1, tops: 1 });
    expect(single?.coverage).toBe(1);
    // Double: two bands across every column.
    expect(double?.bands).toBe(2);
    expect(double?.coverage).toBe(1);
    // Curly: every column has ink, but top edge oscillates across columns.
    expect(curly?.coverage).toBe(1);
    expect(curly?.tops).toBeGreaterThan(2);
    // Dotted and dashed: broken segments along a single band; dotted has lower coverage than dashed.
    expect(dotted?.bands).toBe(1);
    expect(dashed?.bands).toBe(1);
    expect(dotted?.coverage).toBeGreaterThan(0.3);
    expect(dotted?.coverage).toBeLessThan(0.7);
    expect(dashed?.coverage).toBeGreaterThan(dotted?.coverage ?? 1);
    expect(dashed?.coverage).toBeLessThan(0.9);
  });

describe("scrolled-back resize races between screen SAB and view overlay", () => {
  const cleanups: (() => void)[] = [];

  afterEach(() => {
    for (const cleanup of cleanups.splice(0)) cleanup();
  });

  async function mountScrolledPane(cols: number, rows: number) {
    await loadProbeFonts();
    const vt = await loadVt();
    const frame = document.createElement("div");
    const host = document.createElement("div");
    frame.append(host);
    document.body.append(frame);

    const terminal = new VtTestTerminal(vt.runtime, cols, rows);
    const lines = Array.from({ length: 60 }, (_, index) => `line-${index}`).join("\r\n");
    terminal.write(lines);

    const rendererHost = createTestHost();
    const surface = rendererHost.createSurface();
    surface.attach(frame);

    const errors: string[] = [];
    const renderer = surface.createRenderer({
      report: true,
      onEvent(event) {
        if (event.kind === "error") errors.push(event.message);
      },
    });
    renderer.attachScreen(terminal.buffer);
    terminal.onReplace = (buffer) => renderer.attachScreen(buffer);

    const view = mountTerminalView(host, {
      cols,
      rows,
      appearance: PROBE_APPEARANCE,
      model: terminal.model,
      renderer,
    });

    cleanups.push(() => {
      view.dispose();
      renderer.dispose();
      surface.dispose();
      rendererHost.dispose();
      terminal.free();
      frame.remove();
    });

    surface.layout({
      width: 1200,
      height: 800,
      panes: [{ renderer, clip: { x: 0, y: 0, width: 1000, height: 600 }, origin: { x: 0, y: 0 } }],
    });

    const status = await renderer.status;
    expect(status.kind).toBe("ready");

    view.refresh();
    await renderer.whenRendered();
    view.scrollTo(15);
    await renderer.whenRendered();
    expect(errors).toEqual([]);

    return { terminal, view, renderer, errors };
  }

  test("shrink 104->103: view resizes before screen SAB catches up without failing the renderer", async (context) => {
    if (skip) context.skip(skip);
    const { terminal, view, renderer, errors } = await mountScrolledPane(104, 30);

    // Main thread receives grid resize before parse worker publishes 103-col SAB.
    view.resize(103, 30);
    await nextFrames(3);
    expect(errors).toEqual([]);

    // Once SAB catches up to 103 cols, history renders cleanly without another overlay push.
    terminal.resize(103, 30);
    await expect.poll(() => renderer.readText()).toContain("line-15");
    expect(errors).toEqual([]);
  });

  test("grow 103->104: screen SAB resizes before view resizes without failing the renderer", async (context) => {
    if (skip) context.skip(skip);
    const { terminal, view, renderer, errors } = await mountScrolledPane(103, 30);

    // Parse worker publishes 104-col SAB and main-thread refresh runs before grid message arrives.
    terminal.resize(104, 30);
    view.refresh();
    await nextFrames(3);
    expect(errors).toEqual([]);

    // Once view catches up to 104 cols, history renders cleanly at the new width.
    view.resize(104, 30);
    await expect.poll(() => renderer.readText()).toContain("line-15");
    expect(errors).toEqual([]);
  });

  test("same-frame grow 103->104: stale queued overlay is coalesced and does not fail after pullScreen", async (context) => {
    if (skip) context.skip(skip);
    const { terminal, view, renderer, errors } = await mountScrolledPane(103, 30);

    view.scrollTo(14);
    await nextFrames(2);
    view.scrollTo(15);
    view.refresh();
    terminal.resize(104, 30);
    view.resize(104, 30);
    await expect.poll(() => renderer.readText()).toContain("line-15");
    expect(errors).toEqual([]);
  });
});
