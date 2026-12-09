import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { createTerminalEngine, type EngineEvent, type TerminalEngine } from "./engine.ts";
import { INFO, decodePlacements } from "./layout.ts";
import { loadVtModule, nodeWorkerPort, vtWasmPath } from "./node.ts";
import { HEADER, ScreenRows, screenBytes } from "./screen.ts";

// Size-hinted, self-shrinking screen SAB (ADR-0047 decision 4). Expected capacities are literal grid sizes from the ticket
// (100x35 hint, 200x120 unheld grid) and the documented 5/4 headroom rounded up to multiples of 8.
const available = vtWasmPath() !== undefined || process.env.CI !== undefined;
const encoder = new TextEncoder();
let module: WebAssembly.Module;
let engine: TerminalEngine | undefined;

/** 2x2 raw RGBA (f=32): red, green / blue, white, all opaque. */
const RGBA_2X2 = Buffer.from([
  255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 255, 255,
]).toString("base64");

function start(events: EngineEvent[] = []): TerminalEngine {
  engine = createTerminalEngine({
    module,
    spawn: () => nodeWorkerPort(),
    onEvent: (event) => events.push(event),
  });
  return engine;
}

function capacityOf(buffer: SharedArrayBuffer | undefined): [number, number] {
  if (!buffer) throw new Error("No screen buffer yet.");
  const words = new Uint32Array(buffer);
  return [words[HEADER.capCols] ?? 0, words[HEADER.capRows] ?? 0];
}

describe.runIf(available)("size-hinted compact screen buffers", () => {
  beforeAll(async () => {
    module = await loadVtModule();
  });

  afterEach(() => {
    engine?.dispose();
    engine = undefined;
  });

  it("allocates the first SAB at the hinted grid instead of padding the mount grid", async () => {
    const target = start();
    target.mount("hinted", { cols: 100, rows: 35, sizeHint: { cols: 100, rows: 35 } });
    target.mount("plain", { cols: 100, rows: 35 });
    await target.flush();
    expect(capacityOf(target.screen("hinted"))).toEqual([100, 35]);
    expect(target.screen("hinted")?.byteLength).toBe(screenBytes(100, 35));
    expect(capacityOf(target.screen("plain"))).toEqual([128, 48]);
  });

  it("sizes the first SAB to the hint whether the mount grid is smaller or the unheld 200x120", async () => {
    const target = start();
    target.mount("grows", { cols: 80, rows: 24, sizeHint: { cols: 100, rows: 35 } });
    target.mount("unheld", { cols: 200, rows: 120, sizeHint: { cols: 100, rows: 35 } });
    target.setCellSize("unheld", 10, 20);
    await target.flush();
    expect(capacityOf(target.screen("grows"))).toEqual([100, 35]);
    expect(capacityOf(target.screen("unheld"))).toEqual([100, 35]);
    expect(target.screen("unheld")?.byteLength).toBe(screenBytes(100, 35));
  });

  it("keeps the hinted SAB when Presize lands before any output on an unheld 200x120 grid", async () => {
    const events: EngineEvent[] = [];
    const target = start(events);
    target.mount("pane", { cols: 200, rows: 120, sizeHint: { cols: 100, rows: 35 } });
    await target.flush();
    const hinted = target.screen("pane");
    target.resize("pane", 100, 35);
    target.write("pane", encoder.encode("hello\r\nworld"));
    await target.flush();
    expect(target.screen("pane")).toBe(hinted);
    expect(events.filter((event) => event.kind === "screen")).toHaveLength(1);
    if (!hinted) throw new Error("No hinted buffer.");
    const read = new ScreenRows(hinted).readAll();
    if (!read) throw new Error("Torn read on an idle screen.");
    expect([read.cols, read.rows]).toEqual([100, 35]);
    expect([read.text(0), read.text(1)]).toEqual(["hello", "world"]);
  });

  it("grows the hinted SAB and renders the whole grid when output arrives while the grid exceeds the hint", async () => {
    const events: EngineEvent[] = [];
    const target = start(events);
    target.mount("pane", { cols: 200, rows: 120, sizeHint: { cols: 100, rows: 35 } });
    await target.flush();
    const hinted = target.screen("pane");
    // CUP to row 100, column 151: outside the 100x35 hint on both axes.
    target.write("pane", encoder.encode("top\x1b[100;151Hfar"));
    await target.flush();
    const grown = target.screen("pane");
    expect(grown).not.toBe(hinted);
    expect(events.findLast((event) => event.kind === "screen")).toEqual({
      kind: "screen",
      id: "pane",
      buffer: grown,
    });
    if (!grown) throw new Error("No grown buffer.");
    const [capCols, capRows] = capacityOf(grown);
    expect(capCols).toBeGreaterThanOrEqual(200);
    expect(capRows).toBeGreaterThanOrEqual(120);
    const read = new ScreenRows(grown).readAll();
    if (!read) throw new Error("Torn read on an idle screen.");
    expect([read.cols, read.rows]).toEqual([200, 120]);
    expect(read.text(0)).toBe("top");
    expect(read.text(99)).toBe(`${" ".repeat(150)}far`);
  });

  it("publishes a compact SAB when a 200x120 terminal shrinks below half its capacity, keeping text, title, and kitty placements", async () => {
    const events: EngineEvent[] = [];
    const target = start(events);
    target.mount("pane", { cols: 200, rows: 120 });
    target.setCellSize("pane", 10, 20);
    target.write(
      "pane",
      encoder.encode(
        `\x1b]2;build logs\x07first line\r\nsecond line\r\n\x1b_Ga=T,f=32,s=2,v=2,i=9,q=2;${RGBA_2X2}\x1b\\`,
      ),
    );
    await target.flush();
    const large = target.screen("pane");
    expect(capacityOf(large)).toEqual([256, 152]);
    const imagesBefore = events.filter((event) => event.kind === "image").length;

    target.resize("pane", 100, 35);
    await target.flush();
    const compact = target.screen("pane");
    expect(compact).not.toBe(large);
    expect(capacityOf(compact)).toEqual([128, 48]);
    expect(events.findLast((event) => event.kind === "screen")).toEqual({
      kind: "screen",
      id: "pane",
      buffer: compact,
    });

    if (!compact) throw new Error("No compact buffer.");
    const read = new ScreenRows(compact).readAll();
    if (!read) throw new Error("Torn read on an idle screen.");
    expect([read.cols, read.rows]).toEqual([100, 35]);
    expect(read.title).toBe("build logs");
    expect([read.text(0), read.text(1)]).toEqual(["first line", "second line"]);
    const placements = decodePlacements(read.placements, read.info[INFO.placements] ?? 0);
    expect(placements.map(({ image, col, row }) => ({ image, col, row }))).toEqual([
      { image: 9, col: 0, row: 2 },
    ]);
    // The reader of the new SAB has no pixels yet: they are sent again with it.
    expect(events.filter((event) => event.kind === "image").length).toBe(imagesBefore + 1);
  });

  it("keeps the SAB when the shrunk grid still covers half the capacity or the capacity is already compact", async () => {
    const target = start();
    target.mount("big", { cols: 200, rows: 120 });
    target.mount("small", { cols: 40, rows: 12 });
    // 60x20 pads to 80x32: under half of its own fresh capacity, which must not reallocate on every publish.
    target.mount("padded", { cols: 60, rows: 20 });
    await target.flush();
    const big = target.screen("big");
    const small = target.screen("small");
    const padded = target.screen("padded");
    target.resize("big", 180, 120);
    target.resize("small", 10, 3);
    target.write("padded", encoder.encode("one\r\ntwo\r\n"));
    await target.flush();
    expect(target.screen("big")).toBe(big);
    expect(target.screen("small")).toBe(small);
    expect(target.screen("padded")).toBe(padded);
  });
});

// Hidden mounts at the unheld 200x120 grid (SIGO-524 follow-up M1): a capture at that grid leaves about 2.5 MiB of dirty wasm
// pages per terminal (render state + pack buffers), which never shrink. Measured per terminal in Node: 0.93 MiB when the first
// capture runs at a 96x40 pane grid, 3.00 MiB when it runs at 200x120 first.
describe.runIf(available)("hidden mounts defer the capture at the unheld grid", () => {
  beforeAll(async () => {
    module = await loadVtModule();
  });

  afterEach(() => {
    engine?.dispose();
    engine = undefined;
  });

  const MIB = 1024 * 1024;
  const snapshot = encoder.encode(
    `\x1b]2;agent\x07${Array.from({ length: 30 }, (_, row) => `line ${row} ${"x".repeat(60)}`).join("\r\n")}`,
  );

  async function memory(target: TerminalEngine): Promise<number> {
    const stats = await target.stats();
    return stats.reduce((total, stat) => total + stat.memoryBytes, 0);
  }

  it("keeps hidden terminals presized after output near the cost of a pane-sized capture", async () => {
    const terminals = 24;
    const target = start();
    await target.flush();
    const empty = await memory(target);
    for (let index = 0; index < terminals; index += 1) {
      const id = `t${index}`;
      target.mount(id, {
        cols: 200,
        rows: 120,
        sizeHint: { cols: 96, rows: 40 },
        deferCapture: true,
      });
      target.write(id, snapshot);
    }
    await target.flush();
    for (let index = 0; index < terminals; index += 1) target.resize(`t${index}`, 96, 40);
    await target.flush();
    const perTerminal = ((await memory(target)) - empty) / terminals;
    expect(perTerminal).toBeLessThan(1.5 * MIB);
  });

  it("publishes output written before Presize into the hinted SAB once Presize lands", async () => {
    const events: EngineEvent[] = [];
    const target = start(events);
    target.mount("pane", {
      cols: 200,
      rows: 120,
      sizeHint: { cols: 96, rows: 40 },
      deferCapture: true,
    });
    target.write("pane", encoder.encode("\x1b]2;build\x07hello\r\nworld"));
    await target.flush();
    const hinted = target.screen("pane");
    expect(events.filter((event) => event.kind === "title")).toEqual([
      { kind: "title", id: "pane", title: "build" },
    ]);
    target.resize("pane", 96, 40);
    await target.flush();
    expect(target.screen("pane")).toBe(hinted);
    if (!hinted) throw new Error("No hinted buffer.");
    const read = new ScreenRows(hinted).readAll();
    if (!read) throw new Error("Torn read on an idle screen.");
    expect([read.cols, read.rows]).toEqual([96, 40]);
    expect([read.text(0), read.text(1)]).toEqual(["hello", "world"]);
  });

  it("captures the unheld grid on request when a hidden terminal is shown before Presize", async () => {
    const target = start();
    target.mount("pane", {
      cols: 200,
      rows: 120,
      sizeHint: { cols: 96, rows: 40 },
      deferCapture: true,
    });
    target.write("pane", encoder.encode("top\x1b[100;151Hfar"));
    await target.flush();
    target.capture("pane");
    await target.flush();
    const shown = target.screen("pane");
    if (!shown) throw new Error("No screen buffer.");
    const read = new ScreenRows(shown).readAll();
    if (!read) throw new Error("Torn read on an idle screen.");
    expect([read.cols, read.rows]).toEqual([200, 120]);
    expect(read.text(0)).toBe("top");
    expect(read.text(99)).toBe(`${" ".repeat(150)}far`);
  });
});

describe.runIf(available)("hidden mounts without a size hint", () => {
  beforeAll(async () => {
    module = await loadVtModule();
  });

  afterEach(() => {
    engine?.dispose();
    engine = undefined;
  });

  it("captures nothing until Presize lands, even at an unchanged grid", async () => {
    const events: EngineEvent[] = [];
    const target = start(events);
    target.mount("pane", { cols: 96, rows: 40, deferCapture: true });
    target.write("pane", encoder.encode("hello"));
    await target.flush();
    const buffer = target.screen("pane");
    if (!buffer) throw new Error("No screen buffer.");
    expect(new Uint32Array(buffer)[HEADER.frame]).toBe(0);
    target.resize("pane", 96, 40);
    await target.flush();
    const read = new ScreenRows(buffer).readAll();
    if (!read) throw new Error("Torn read on an idle screen.");
    expect(read.text(0)).toBe("hello");
  });
});
