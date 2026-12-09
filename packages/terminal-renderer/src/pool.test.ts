// ActiveRendererPool (ADR-0047 decisions 3 and 6) through the renderer module's public calls (`renderer` in core.ts): only placed
// panes hold a `WebRenderer` slot, the pool keeps at most 12 slots (elastic while one scene shows more), a switch draws the complete
// target scene in the same call, and panes off the stage cost zero main-thread wakeups. Surfaces use fake GPU targets whose
// pane renderers decode the rows they were given, so each presented frame's text is checked against literal screen content.
import { ScreenWriter, type PackedFrame } from "@sigo/terminal-vt/screen";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import type { WebRenderer, WebSurface } from "#wasm";

import type { SurfacePlacement } from "./contract.ts";
import { renderer } from "./core.ts";
import { ACTIVE_RENDERER_SLOTS } from "./pool.ts";
import { setScreenWaitTimeout } from "./screen-source.ts";
import { panes, setOutlet, surfaces } from "./state.ts";

function frame(
  cols: number,
  rows: number,
  lines: readonly string[],
  dirty?: number[],
): PackedFrame {
  const cells = new Uint32Array(cols * rows * 4);
  lines.forEach((line, y) => {
    for (let x = 0; x < line.length && x < cols; x += 1)
      cells[(y * cols + x) * 4] = line.charCodeAt(x);
  });
  const info = new Uint32Array(32);
  info[0] = cols;
  info[1] = rows;
  const marks = new Uint8Array(rows);
  for (const y of dirty ?? lines.map((_, index) => index)) marks[y] = 1;
  return { cols, rows, info, cells, extras: new Uint32Array(rows * 256), dirty: marks };
}

interface FakeLog {
  created: number;
  freed: number;
  prepares: number;
  /** One entry per presented frame: the text of every pane drawn in it, in draw order. */
  frames: string[][];
}

interface FakeRenderer {
  readonly serial: number;
  readonly appliedRows: number[][];
  readonly kitty: number[];
}

function decode(cells: Uint32Array, cols: number): string {
  let text = "";
  for (let x = 0; x < cols; x += 1) {
    const code = cells[x * 4] ?? 0;
    text += code ? String.fromCharCode(code) : " ";
  }
  return text.trimEnd();
}

function fakeRenderer(log: FakeLog): WebRenderer & FakeRenderer {
  let cols = 0;
  let height = 0;
  const grid = new Map<number, string>();
  const fake = {
    serial: log.created,
    appliedRows: [] as number[][],
    kitty: [] as number[],
    setScreen(nextCols: number, nextRows: number) {
      if (nextCols !== cols || nextRows !== height) grid.clear();
      cols = nextCols;
      height = nextRows;
    },
    applyRow(y: number, cells: Uint32Array) {
      grid.set(y, decode(cells, cols));
      fake.appliedRows.push([y]);
    },
    applyRows(rows: Uint16Array, cells: Uint32Array) {
      rows.forEach((y, index) =>
        grid.set(y, decode(cells.subarray(index * cols * 4, (index + 1) * cols * 4), cols)),
      );
      fake.appliedRows.push([...rows]);
    },
    setOverlay() {},
    setScroll() {},
    setKittyOffset() {},
    setMatches() {},
    setPrediction() {},
    setKittyImage(id: number) {
      fake.kitty.push(id);
    },
    setKittyPlacements() {},
    clearKitty() {
      fake.kitty.length = 0;
    },
    setCursorBlink() {},
    prepare() {
      log.prepares += 1;
      return false;
    },
    glyphsStale() {
      return false;
    },
    text() {
      const lines: string[] = [];
      for (let y = 0; y < height; y += 1) lines.push(grid.get(y) ?? "");
      while (lines.length && !lines.at(-1)) lines.pop();
      return lines.join("\n");
    },
    takeError() {
      return undefined;
    },
    gpuIdle() {
      return Promise.resolve();
    },
    free() {
      log.freed += 1;
    },
  };
  return fake as unknown as WebRenderer & FakeRenderer;
}

function fakeSurface(log: FakeLog): WebSurface {
  const target = {
    pane() {
      log.created += 1;
      return fakeRenderer(log);
    },
    begin() {
      log.frames.push([]);
      return true;
    },
    drawPane(pane: WebRenderer) {
      log.frames.at(-1)?.push(pane.text());
    },
    drawImage() {},
    finish() {},
    free() {},
  };
  return target as unknown as WebSurface;
}

const SURFACE = 7_001;
let nextPane = 7_100;
let seq = 0;
let log: FakeLog;
const opened: number[] = [];

function placements(ids: readonly number[]): SurfacePlacement[] {
  return ids.map((pane, index) => ({
    pane,
    x: index * 100,
    y: 0,
    width: 100,
    height: 50,
    originX: 0,
    originY: 0,
  }));
}

/** Present `ids` as the visible scene; returns the texts drawn in the frame submitted inside this call. */
function present(ids: readonly number[]): string[] | undefined {
  const before = log.frames.length;
  seq += 1;
  renderer.layoutSurface(SURFACE, seq, placements(ids), { draws: [], icons: [], clear: false });
  return log.frames.length > before ? log.frames.at(-1) : undefined;
}

/** Open a pane with its own screen showing `text` on row 0. */
function openPane(text: string): { id: number; writer: ScreenWriter } {
  const id = nextPane;
  nextPane += 1;
  renderer.openPane(id, SURFACE, false);
  opened.push(id);
  const writer = new ScreenWriter(12, 3);
  writer.publish(frame(12, 3, [text]), "");
  renderer.attachScreen(id, writer.buffer);
  return { id, writer };
}

function rendererOf(id: number): (WebRenderer & FakeRenderer) | undefined {
  return panes.get(id)?.renderer as (WebRenderer & FakeRenderer) | undefined;
}

beforeEach(() => {
  log = { created: 0, freed: 0, prepares: 0, frames: [] };
  surfaces.set(SURFACE, {
    id: SURFACE,
    backend: "webgpu",
    target: fakeSurface(log),
    pendingCanvas: undefined,
    pendingSize: undefined,
    placements: [],
    chrome: [],
    icons: new Map(),
    definedIcons: new Set(),
    clearChrome: false,
    seq: 0,
    presentedSeq: 0,
    dirty: false,
    parked: false,
    failed: false,
  });
  setOutlet(() => {});
});

afterEach(() => {
  for (const id of opened.splice(0)) renderer.closePane(id);
  surfaces.delete(SURFACE);
  setScreenWaitTimeout(undefined);
  vi.restoreAllMocks();
});

describe("ActiveRendererPool", () => {
  test("only placed panes hold a renderer slot", () => {
    const [a, b, c] = [openPane("alpha"), openPane("beta"), openPane("gamma")];
    expect(present([a.id])).toEqual(["alpha"]);
    expect(log.created).toBe(1);
    expect(rendererOf(b.id)).toBeUndefined();
    expect(rendererOf(c.id)).toBeUndefined();
    expect(renderer.poolStats().slots).toBe(1);
  });

  test("switching across 20 panes keeps at most 12 slots and draws every target scene complete in the same call", () => {
    const all = Array.from({ length: 20 }, (_, index) => openPane(`pane-${index}`));
    for (let tab = 0; tab < 10; tab += 1) {
      const pair = [all[2 * tab], all[2 * tab + 1]].map((pane) => pane?.id ?? -1);
      expect(present(pair)).toEqual([`pane-${2 * tab}`, `pane-${2 * tab + 1}`]);
      expect(renderer.poolStats().slots).toBeLessThanOrEqual(ACTIVE_RENDERER_SLOTS);
    }
    expect(log.created).toBe(ACTIVE_RENDERER_SLOTS);
    // The first tab's slots were reused for later tabs: revisiting it binds cold slots and still draws the whole screen at once.
    expect(rendererOf(all[0]?.id ?? -1)).toBeUndefined();
    expect(present([all[0]?.id ?? -1, all[1]?.id ?? -1])).toEqual(["pane-0", "pane-1"]);
    expect(log.created).toBe(ACTIVE_RENDERER_SLOTS);
  });

  test("a hot slot syncs only the rows written while its pane was off the stage", () => {
    const a = openPane("alpha");
    const b = openPane("beta");
    present([a.id]);
    present([b.id]);
    const slot = rendererOf(a.id);
    a.writer.publish(frame(12, 3, ["alpha", "row one"], [1]), "");
    expect(present([a.id])).toEqual(["alpha\nrow one"]);
    expect(rendererOf(a.id)).toBe(slot);
    expect(slot?.appliedRows.at(-1)).toEqual([1]);
  });

  test("a scene with more than 12 panes draws them all, and the extra slots are freed after leaving it", () => {
    const many = Array.from({ length: 14 }, (_, index) => openPane(`p${index}`));
    const others = [openPane("x"), openPane("y")];
    expect(present(many.map((pane) => pane.id))).toEqual(many.map((_, index) => `p${index}`));
    expect(renderer.poolStats().slots).toBe(14);
    expect(present(others.map((pane) => pane.id))).toEqual(["x", "y"]);
    expect(renderer.poolStats().slots).toBe(ACTIVE_RENDERER_SLOTS);
    expect(log.freed).toBe(2);
  });

  test("kitty pixels received off the stage are uploaded before the pane's first frame, also after its slot was reused", () => {
    const a = openPane("image");
    const placement = new Uint32Array(16);
    placement[0] = 5;
    placement[1] = 1;
    a.writer.publish({ ...frame(12, 3, ["image"]), placements: placement }, "");
    renderer.putKittyImage(a.id, {
      image: 5,
      generation: 1,
      frame: 1,
      width: 1,
      height: 1,
      imageWidth: 1,
      imageHeight: 1,
      rgba: new Uint8Array(4),
    });
    present([a.id]);
    expect(rendererOf(a.id)?.kitty).toEqual([5]);
    const fillers = Array.from({ length: ACTIVE_RENDERER_SLOTS }, (_, index) =>
      openPane(`f${index}`),
    );
    present(fillers.map((pane) => pane.id));
    expect(rendererOf(a.id)).toBeUndefined();
    present([a.id]);
    expect(rendererOf(a.id)?.kitty).toEqual([5]);
  });

  test("kitty pixels survive frames that list no placement for them (placement outside a parked grid)", () => {
    const a = openPane("parked");
    // The VT lists only placements inside the current grid: a pane parked on a tiny grid publishes none.
    a.writer.publish(frame(12, 3, ["parked"]), "");
    renderer.putKittyImage(a.id, {
      image: 7,
      generation: 1,
      frame: 1,
      width: 1,
      height: 1,
      imageWidth: 1,
      imageHeight: 1,
      rgba: new Uint8Array(4),
    });
    present([a.id]);
    a.writer.publish(frame(12, 3, ["parked again"]), "");
    present([a.id]);
    const fillers = Array.from({ length: ACTIVE_RENDERER_SLOTS }, (_, index) =>
      openPane(`g${index}`),
    );
    present(fillers.map((pane) => pane.id));
    present([a.id]);
    expect(rendererOf(a.id)?.kitty).toEqual([7]);
  });

  test("a switch submits once: binding a slot schedules no follow-up frame", async () => {
    const a = openPane("alpha");
    const b = openPane("beta");
    present([a.id]);
    await new Promise((resolve) => setTimeout(resolve, 20));
    const frames = log.frames.length;
    expect(present([b.id])).toEqual(["beta"]);
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(log.frames.length).toBe(frames + 1);
  });

  test("output on panes off the stage wakes no frame and prepares nothing", async () => {
    const visible = openPane("visible");
    const hot = openPane("hot");
    const cold = openPane("cold");
    present([hot.id]);
    present([visible.id]);
    await new Promise((resolve) => setTimeout(resolve, 20));
    const raf = vi.spyOn(window, "requestAnimationFrame");
    const prepares = log.prepares;
    for (let index = 0; index < 20; index += 1) {
      hot.writer.publish(frame(12, 3, [`hot ${index}`]), "");
      cold.writer.publish(frame(12, 3, [`cold ${index}`]), "");
    }
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(raf).not.toHaveBeenCalled();
    expect(log.prepares).toBe(prepares);
    expect(renderer.poolStats().watching).toBe(1);
  });

  test("a visible watcher whose wait times out without a new frame stays silent", async () => {
    setScreenWaitTimeout(5);
    const a = openPane("idle");
    present([a.id]);
    await new Promise((resolve) => setTimeout(resolve, 20));
    const raf = vi.spyOn(window, "requestAnimationFrame");
    const prepares = log.prepares;
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(raf).not.toHaveBeenCalled();
    expect(log.prepares).toBe(prepares);
    a.writer.publish(frame(12, 3, ["idle", "woke"]), "");
    await expect.poll(() => log.frames.at(-1)).toEqual(["idle\nwoke"]);
  });

  test("reading the text of a pane off the stage reads its screen buffer", async () => {
    const a = openPane("first");
    a.writer.publish(frame(12, 3, ["first", "second"]), "");
    const texts: string[] = [];
    setOutlet((event) => {
      if (event.kind === "text") texts.push(event.text);
    });
    renderer.readText(a.id, 1);
    await expect.poll(() => texts).toEqual(["first\nsecond"]);
  });
});
