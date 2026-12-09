// Output pacing under a neighbor flood (ADR-0049 decision 6, SIGO-528): interactive output draws on the next macrotask in a
// selective batch that leaves streaming panes to their own tick, and a torn screen read retries on the output clock.
// Fake timers drive setTimeout, requestAnimationFrame, and performance.now; module state persists across tests, so every test
// starts by moving the clock well past any previous tick.
import {
  HEADER,
  RowStaging,
  ScreenRows,
  ScreenWriter,
  type PackedFrame,
} from "@sigo/terminal-vt/screen";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";

import type { WebRenderer, WebSurface } from "#wasm";

import { drawNow, forgetOutput, markOutput, noteInput, TICK_FRAME_LEAD_MS } from "./frames.ts";
import { openScreen, pullScreen } from "./screen-source.ts";
import { panes, setOutlet, surfaces } from "./state.ts";
import type { Pane, Surface } from "./state.ts";

function fakeRenderer() {
  const calls = { prepare: 0, setScreen: 0 };
  const mock = {
    setScreen() {
      calls.setScreen += 1;
    },
    applyRow() {},
    applyRows() {},
    setOverlay() {},
    setScroll() {},
    setKittyOffset() {},
    setMatches() {},
    setPrediction() {},
    prepare() {
      calls.prepare += 1;
      return false;
    },
    glyphsStale() {
      return false;
    },
    text() {
      return "";
    },
    takeError() {
      return undefined;
    },
    gpuIdle() {
      return Promise.resolve();
    },
    free() {},
  };
  return { renderer: mock as unknown as WebRenderer, calls };
}

function fakeTarget() {
  const calls = { begin: 0, drawn: [] as WebRenderer[] };
  const mock = {
    begin() {
      calls.begin += 1;
      return true;
    },
    drawPane(renderer: WebRenderer) {
      calls.drawn.push(renderer);
    },
    finish() {},
    free() {},
  };
  return { target: mock as unknown as WebSurface, calls };
}

function makeFrame(cols: number, rows: number, line: string): PackedFrame {
  const cells = new Uint32Array(cols * rows * 4);
  for (let x = 0; x < line.length && x < cols; x += 1) cells[x * 4] = line.codePointAt(x) ?? 0;
  const info = new Uint32Array(32);
  info[0] = cols;
  info[1] = rows;
  return {
    cols,
    rows,
    info,
    cells,
    extras: new Uint32Array(rows * 256),
    dirty: new Uint8Array(rows).fill(1),
  };
}

let nextId = 9500;
const created: { panes: Pane[]; surfaces: number[] } = { panes: [], surfaces: [] };

/** One surface with `count` placed panes, each with a fake renderer; all panes are prepared once before the test acts. */
function stage(count: number) {
  const surfaceId = nextId++;
  const target = fakeTarget();
  const ids = Array.from({ length: count }, () => nextId++);
  const surface: Surface = {
    id: surfaceId,
    backend: "webgpu",
    target: target.target,
    pendingCanvas: undefined,
    pendingSize: undefined,
    placements: ids.map((pane, index) => ({
      pane,
      x: index * 100,
      y: 0,
      width: 100,
      height: 100,
      originX: 0,
      originY: 0,
    })),
    chrome: [],
    icons: new Map(),
    definedIcons: new Set(),
    clearChrome: false,
    seq: 1,
    presentedSeq: 0,
    dirty: true,
    failed: false,
  };
  surfaces.set(surfaceId, surface);
  created.surfaces.push(surfaceId);
  const staged = ids.map((id) => {
    const mock = fakeRenderer();
    const pane: Pane = {
      id,
      report: false,
      renderer: mock.renderer,
      placed: true,
      opened: true,
      look: undefined,
      pendingOverlay: undefined,
      overlay: undefined,
      received: 1,
      applied: 0,
      applyMs: 0,
      dirty: false,
      prepared: false,
      failed: false,
      stopBlink: undefined,
      blinkOn: true,
      screen: undefined,
      reads: [],
      surface: surfaceId,
      kittyImages: new Map(),
    };
    panes.set(id, pane);
    created.panes.push(pane);
    return { pane, calls: mock.calls };
  });
  return { target: target.calls, panes: staged };
}

function at(ms: number) {
  vi.advanceTimersByTime(ms);
}

beforeAll(() => {
  vi.useFakeTimers({
    toFake: [
      "setTimeout",
      "clearTimeout",
      "requestAnimationFrame",
      "cancelAnimationFrame",
      "performance",
    ],
  });
});

afterAll(() => {
  vi.useRealTimers();
});

let frameSpy: { mockRestore(): void } | undefined;

beforeEach(() => {
  // Flush whatever a previous test left pending and leave every earlier pane quiet.
  at(1000);
  // Animation frames arrive right away (a vsync at every instant), so tick times below are exact; tests that care about the frame
  // itself replace this.
  frameSpy = vi.spyOn(globalThis, "requestAnimationFrame").mockImplementation((callback) => {
    callback(performance.now());
    return 0;
  });
});

afterEach(() => {
  frameSpy?.mockRestore();
  for (const pane of created.panes.splice(0)) {
    forgetOutput(pane);
    panes.delete(pane.id);
  }
  for (const id of created.surfaces.splice(0)) surfaces.delete(id);
  at(1000);
  setOutlet(() => {});
});

/** Drive `flood` into steady streaming: a quiet-first draw, then output that lands on the shared tick. Returns right as the tick drew. */
function streamUntilTick(flood: Pane) {
  // Leave the initial draw behind so the quiet-first output draws on the next macrotask under the old pacing too.
  at(20);
  markOutput(flood);
  at(0);
  at(3);
  markOutput(flood);
  // The stream tick is 16 ms after the quiet-first draw and asks for its frame ahead of that.
  at(16 - TICK_FRAME_LEAD_MS - 3);
}

describe("interactive output under a neighbor flood (SIGO-528)", () => {
  test("echo right after a streaming tick draws on the next macrotask, not the next animation frame", () => {
    const { panes: staged } = stage(2);
    const [flood, echo] = staged;
    if (!flood || !echo) throw new Error("stage");
    drawNow();
    streamUntilTick(flood.pane);
    expect(flood.calls.prepare).toBe(3);

    at(2);
    noteInput(echo.pane);
    markOutput(echo.pane);
    const before = echo.calls.prepare;
    at(0);
    expect(echo.calls.prepare).toBe(before + 1);
  });

  test("echo that arrives while a frame is pending draws inside that frame, ahead of the macrotask", () => {
    const { target, panes: staged } = stage(2);
    const [flood, echo] = staged;
    if (!flood || !echo) throw new Error("stage");
    drawNow();
    streamUntilTick(flood.pane);

    // The main thread runs the pending frame (streaming panes' view work) before any queued macrotask: hold frames and run them
    // before the timers, as Chromium does once a frame is due.
    const frames: FrameRequestCallback[] = [];
    const spy = vi.spyOn(globalThis, "requestAnimationFrame").mockImplementation((callback) => {
      frames.push(callback);
      return frames.length;
    });
    // The flood keeps writing: it waits for its next tick.
    at(1);
    markOutput(flood.pane);
    at(1);
    noteInput(echo.pane);
    markOutput(echo.pane);
    const before = echo.calls.prepare;
    const begins = target.begin;
    spy.mockRestore();
    for (const callback of frames.splice(0)) callback(performance.now());
    expect(echo.calls.prepare).toBe(before + 1);
    // The macrotask that raced the frame finds nothing left to draw.
    at(0);
    expect(echo.calls.prepare).toBe(before + 1);
    expect(target.begin).toBe(begins + 1);
  });

  test("with no pane streaming, interactive output asks for no animation frame", () => {
    const { panes: staged } = stage(2);
    const [, echo] = staged;
    if (!echo) throw new Error("stage");
    drawNow();
    at(20);
    const frames = vi.spyOn(globalThis, "requestAnimationFrame");
    frames.mockClear();
    noteInput(echo.pane);
    markOutput(echo.pane);
    const before = echo.calls.prepare;
    at(0);
    expect(echo.calls.prepare).toBe(before + 1);
    expect(frames).not.toHaveBeenCalled();
  });

  test("an echo batch neither prepares the streaming pane nor moves its tick", () => {
    const { target, panes: staged } = stage(2);
    const [flood, echo] = staged;
    if (!flood || !echo) throw new Error("stage");
    drawNow();
    streamUntilTick(flood.pane);
    const floodPrepared = flood.calls.prepare;

    // New flood output waits for the tick 16 ms after the last tick draw.
    at(1);
    markOutput(flood.pane);
    at(1);
    noteInput(echo.pane);
    markOutput(echo.pane);
    const drawnBefore = target.drawn.length;
    at(0);
    expect(echo.calls.prepare).toBeGreaterThan(0);
    expect(flood.calls.prepare).toBe(floodPrepared);
    expect(flood.pane.dirty).toBe(true);
    // The echo frame still draws the flood pane with its last prepared content.
    expect(target.drawn.slice(drawnBefore)).toContain(flood.pane.renderer);

    // More flood output after the echo must keep the original tick phase (16 ms after the last tick draw, less the frame lead).
    at(1);
    markOutput(flood.pane);
    at(16 - TICK_FRAME_LEAD_MS - 4);
    expect(flood.calls.prepare).toBe(floodPrepared);
    at(1);
    expect(flood.calls.prepare).toBe(floodPrepared + 1);
    expect(flood.pane.dirty).toBe(false);
  });
});

describe("streaming tick phase (SIGO-528)", () => {
  test("a streaming tick draws on an animation frame, never on a bare timer between vsyncs", () => {
    const { panes: staged } = stage(2);
    const [flood] = staged;
    if (!flood) throw new Error("stage");
    drawNow();
    streamUntilTick(flood.pane);
    const prepared = flood.calls.prepare;

    // Hold every animation frame: the tick may only draw from inside one.
    const frames: FrameRequestCallback[] = [];
    const spy = vi.spyOn(globalThis, "requestAnimationFrame").mockImplementation((callback) => {
      frames.push(callback);
      return frames.length;
    });
    at(1);
    markOutput(flood.pane);
    at(40);
    expect(flood.calls.prepare).toBe(prepared);
    expect(frames.length).toBe(1);
    spy.mockRestore();
    for (const callback of frames.splice(0)) callback(performance.now());
    expect(flood.calls.prepare).toBe(prepared + 1);
  });

  test("the tick asks for its frame ahead of the due time, so it lands on the first vsync after it", () => {
    const { panes: staged } = stage(2);
    const [flood] = staged;
    if (!flood) throw new Error("stage");
    drawNow();
    streamUntilTick(flood.pane);
    const frames = vi.spyOn(globalThis, "requestAnimationFrame");
    frames.mockClear();
    at(1);
    markOutput(flood.pane);
    // The stream tick is 16 ms after the last tick draw: its frame is requested about half a 60 Hz frame early.
    at(16 - TICK_FRAME_LEAD_MS - 2);
    expect(frames).not.toHaveBeenCalled();
    at(1);
    expect(frames).toHaveBeenCalledTimes(1);
  });
});

describe("torn screen reads (SIGO-528)", () => {
  test("a read that loses the seqlock retries on the output clock, not on the next animation frame", () => {
    const { target, panes: staged } = stage(2);
    const [torn, other] = staged;
    if (!torn || !other) throw new Error("stage");
    const writer = new ScreenWriter(4, 2);
    writer.publish(makeFrame(4, 2, "a"), "");
    torn.pane.screen = openScreen(writer.buffer);
    drawNow();
    expect(torn.calls.setScreen).toBe(1);
    at(20);

    // Two panes stream at once: the shared tick steps down to 32 ms.
    writer.publish(makeFrame(4, 2, "b"), "");
    markOutput(torn.pane);
    markOutput(other.pane);
    at(0);
    expect(torn.calls.setScreen).toBe(2);
    at(5);
    writer.publish(makeFrame(4, 2, "c"), "");
    markOutput(torn.pane);
    markOutput(other.pane);
    // The writer holds the seqlock (odd sequence) when the tick reads.
    const words = new Int32Array(writer.buffer);
    Atomics.add(words, HEADER.seq, 1);
    // The busy tick (32 ms after the quiet-first draw) draws on its frame, requested ahead of the due time.
    at(32 - TICK_FRAME_LEAD_MS - 5);
    expect(torn.calls.setScreen).toBe(2);
    const begins = target.begin;
    const frames = vi.spyOn(globalThis, "requestAnimationFrame");
    frames.mockClear();

    // Nothing redraws (and no animation frame is requested) until the next busy tick, 32 ms after the failed one (less the frame lead).
    at(32 - TICK_FRAME_LEAD_MS - 1);
    expect(target.begin).toBe(begins);
    expect(frames).not.toHaveBeenCalled();
    Atomics.add(words, HEADER.seq, 1);
    at(1);
    expect(frames).toHaveBeenCalledTimes(1);
    expect(torn.calls.setScreen).toBe(3);
  });

  test("a pull makes a single seqlock attempt and leaves the retry to the output clock", () => {
    const writer = new ScreenWriter(4, 2);
    writer.publish(makeFrame(4, 2, "a"), "");
    const words = new Int32Array(writer.buffer);
    let interfered = false;
    // The writer publishes while the first attempt copies rows; a second attempt would succeed.
    class InterferingStaging extends RowStaging {
      override reserve(rows: number, cols: number) {
        if (!interfered) {
          interfered = true;
          Atomics.add(words, HEADER.seq, 2);
        }
        return super.reserve(rows, cols);
      }
    }
    const screen = {
      ...openScreen(writer.buffer),
      rows: new ScreenRows(writer.buffer, new InterferingStaging()),
    };
    const { renderer, calls } = fakeRenderer();
    expect(pullScreen(screen, renderer)).toBeUndefined();
    expect(calls.setScreen).toBe(0);
    expect(pullScreen(screen, renderer)).toBeDefined();
    expect(calls.setScreen).toBe(1);
  });
});
