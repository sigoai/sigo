// ActiveRendererPool memory bound (ADR-0049 decision 3, SIGO-528): visiting 80 terminals (160x48 full screens, a large visible pane)
// two at a time keeps the renderer's wasm linear memory at the 12-slot level instead of growing with every terminal ever shown. Runs
// on the real renderer module (WebGPU when available, then forced WebGL2) in its own page so the wasm high-water mark is this file's.
// Switches are paced by presentation like real input: WebGL2 reclaims upload staging only once its GL fences signal, so a tight
// synchronous loop measures unreclaimed staging rather than the pool.
import { ScreenWriter, type PackedFrame } from "@sigo/terminal-vt/screen";
import { afterEach, beforeAll, describe, expect, test } from "vitest";
import { page } from "vitest/browser";

import type { TerminalRendererLook } from "./client.ts";
import { createTestHost, loadProbeFonts, PROBE_FONT, prerequisites } from "./testing/panes.ts";

const COLS = 160;
const ROWS = 48;
const TERMINALS = 80;
const MIB = 1024 * 1024;

let skip: string | undefined;
const cleanups: (() => void)[] = [];

beforeAll(async () => {
  await page.viewport(800, 400);
  skip = await prerequisites();
  await loadProbeFonts();
});

afterEach(() => {
  for (const cleanup of cleanups.splice(0).toReversed()) cleanup();
});

/** A full screen of distinct printable text (every cell shaped). */
function fullFrame(seed: number): PackedFrame {
  const cells = new Uint32Array(COLS * ROWS * 4);
  for (let y = 0; y < ROWS; y += 1)
    for (let x = 0; x < COLS; x += 1) cells[(y * COLS + x) * 4] = 0x21 + ((x + y + seed) % 90);
  const info = new Uint32Array(32);
  info[0] = COLS;
  info[1] = ROWS;
  return {
    cols: COLS,
    rows: ROWS,
    info,
    cells,
    extras: new Uint32Array(ROWS * 256),
    dirty: new Uint8Array(ROWS).fill(1),
  };
}

const LOOK: TerminalRendererLook = {
  cols: COLS,
  rows: ROWS,
  cellWidth: 4,
  cellHeight: 8,
  baseline: 6,
  dpr: 1,
  fontFamily: PROBE_FONT,
  fontSize: 6,
  foreground: 0xe8e8e8,
  background: 0x101418,
  cursor: 0xffcc00,
  palette: Array.from({ length: 16 }, () => 0),
  cursorStyle: "block",
  focused: false,
  cursorBlink: false,
  selectionBackground: 0x334455,
  selectionForeground: 0xffffff,
};

describe.each([{ backend: "auto" }, { backend: "webgl2" }] as const)(
  "ActiveRendererPool memory ($backend)",
  ({ backend }) => {
    // Allow software WebGL2 more than the default 15 seconds to present all 40 pairs.
    test("80 terminals visited two at a time keep renderer wasm memory under 30 MiB", async (context) => {
      if (skip) return context.skip(skip);
      const gpu = createTestHost(backend);
      cleanups.push(() => gpu.dispose());
      const container = document.createElement("div");
      Object.assign(container.style, {
        position: "fixed",
        left: "0",
        top: "0",
        width: "800px",
        height: "400px",
      });
      document.body.append(container);
      cleanups.push(() => container.remove());
      const surface = gpu.createSurface();
      cleanups.push(() => surface.dispose());
      surface.attach(container);
      const panes = Array.from({ length: TERMINALS }, (_, index) => {
        const slot = document.createElement("div");
        container.append(slot);
        const renderer = surface.createRenderer();
        cleanups.push(() => renderer.dispose());
        renderer.attach(slot);
        renderer.configure(LOOK);
        const writer = new ScreenWriter(COLS, ROWS);
        writer.publish(fullFrame(index), "");
        renderer.attachScreen(writer.buffer);
        return renderer;
      });
      const rendererAt = (index: number) => {
        const renderer = panes[index];
        if (!renderer) throw new Error(`No pane ${index}`);
        return renderer;
      };
      const place = (first: number) =>
        surface.layout({
          width: 800,
          height: 400,
          panes: [first, first + 1].map((index, at) => ({
            renderer: rendererAt(index),
            clip: { x: at * 400, y: 0, width: 400, height: 400 },
            origin: { x: 0, y: 0 },
          })),
        });
      await surface.whenPresented(place(0));
      for (let first = 2; first < TERMINALS; first += 2) {
        await surface.whenPresented(place(first));
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(gpu.poolStats()?.slots).toBeLessThanOrEqual(12);
      }
      await surface.whenPresented(place(0));
      const stats = gpu.poolStats();
      expect(stats?.watching).toBe(2);
      expect(stats?.wasmBytes).toBeGreaterThan(0);
      expect(stats?.wasmBytes ?? Number.POSITIVE_INFINITY).toBeLessThan(30 * MIB);
    }, 45_000);
  },
);
