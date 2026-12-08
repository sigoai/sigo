// Acceptance (SIGO-187): one GPU device renders multiple panes -- panes on the same host (one Worker) each render to
// their own surface without cross-talk, and closing one leaves the others updating normally. When WebGPU is forced off,
// WebGL2 fallback renders the probe screen identically cell for cell. Reference screenshots come from separate hosts
// (separate Worker and device) rendering one pane each: cross-talk or resource-release bugs cause divergence, while
// per-frame correctness itself is checked by render.test's fixed expectations.
import { afterEach, beforeAll, describe, expect, test } from "vitest";
import { page } from "vitest/browser";

import { readTerminalRendererText } from "./client.ts";
import type { TerminalRendererHost } from "./client.ts";
import { COLS, ROWS, compareCells, probeScreen } from "./testing/cells.ts";
import {
  PROBE_FONT,
  PROBE_THEME,
  createTestHost,
  mountPane,
  prerequisites,
  shoot,
} from "./testing/panes.ts";
import type { Pane } from "./testing/panes.ts";

const APPEARANCE = { fontFamily: PROBE_FONT, fontSize: 16, cursorBlink: false, theme: PROBE_THEME };
const ESC = "\x1b[";

/** Second pane screen: distinct text and background from probe so any cross-talk is immediately obvious. */
function otherScreen(label: string): string {
  const lines = [
    `${ESC}44m pane ${label} ${ESC}0m ${ESC}32mgreen${ESC}0m ${ESC}1;35mbold magenta${ESC}0m`,
    `${ESC}48;5;202m${" ".repeat(20)}${ESC}0m ${label.repeat(10)}`,
    "third line ASCII mixed 0123",
  ];
  return `${ESC}2J${ESC}H${lines.join("\r\n")}`;
}

/** Text read back from otherScreen (strip SGR and trailing spaces per line). */
function otherText(label: string): string {
  return otherScreen(label)
    .slice(`${ESC}2J${ESC}H`.length)
    .split("\r\n")
    .map((line) =>
      line
        .split(ESC)
        .map((part, index) => (index === 0 ? part : part.slice(part.indexOf("m") + 1)))
        .join("")
        .trimEnd(),
    )
    .join("\n");
}

let skip: string | undefined;
/** Whether WebGPU can actually present to a canvas on this machine: probe once before creating any canvas (probing failure crashes the GPU process and drops existing WebGL contexts). */
let presents = false;
const panes: Pane[] = [];
const hosts: TerminalRendererHost[] = [];

beforeAll(async () => {
  await page.viewport(1600, 1000);
  presents = await webgpuPresents();
  skip = await prerequisites();
});

afterEach(() => {
  for (const pane of panes.splice(0)) pane.cleanup();
  for (const host of hosts.splice(0)) host.dispose();
});

/** Minimal WebGPU interfaces used in tests (tsconfig omits WebGPU types). */
interface ProbeGpu {
  requestAdapter(): Promise<{ requestDevice(): Promise<ProbeDevice> } | null>;
  getPreferredCanvasFormat(): string;
}
interface ProbeDevice {
  readonly queue: { submit(buffers: unknown[]): void; onSubmittedWorkDone(): Promise<void> };
  createCommandEncoder(): {
    beginRenderPass(descriptor: unknown): { end(): void };
    finish(): unknown;
  };
  destroy(): void;
}

/**
 * Whether WebGPU can actually present to a canvas on this machine (beyond adapter availability): on headless Linux without a GPU,
 * Chromium's SwiftShader fallback adapter loses the device on first canvas submit, so the renderer should fall back to WebGL2.
 */
async function webgpuPresents(): Promise<boolean> {
  const gpu = (navigator as { gpu?: ProbeGpu }).gpu;
  const adapter = await gpu?.requestAdapter();
  if (!gpu || !adapter) return false;
  const device = await adapter.requestDevice();
  try {
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("webgpu") as unknown as {
      configure(configuration: unknown): void;
      getCurrentTexture(): { createView(): unknown };
    } | null;
    if (!context) return false;
    context.configure({ device, format: gpu.getPreferredCanvasFormat() });
    const encoder = device.createCommandEncoder();
    encoder
      .beginRenderPass({
        colorAttachments: [
          { view: context.getCurrentTexture().createView(), loadOp: "clear", storeOp: "store" },
        ],
      })
      .end();
    device.queue.submit([encoder.finish()]);
    await device.queue.onSubmittedWorkDone();
    return true;
  } catch {
    return false;
  } finally {
    device.destroy();
  }
}

function host(backend: "auto" | "webgl2"): TerminalRendererHost {
  const created = createTestHost(backend);
  hosts.push(created);
  return created;
}

/** Reference pane: each opens on its own host (dedicated Worker and device). */
async function mountReference(screen: string) {
  return mount(host("auto"), screen);
}

async function mount(gpu: TerminalRendererHost, screen: string) {
  const pane = await mountPane({ cols: COLS, rows: ROWS, appearance: APPEARANCE, host: gpu });
  panes.push(pane);
  pane.write(screen);
  await pane.settle();
  // Playwright WebKit: the first screenshot of a newly created WebGPU canvas on the page is always white; discard one shot first.
  await shoot(canvasOf(pane));
  return pane;
}

function canvasOf(pane: Pane): HTMLCanvasElement {
  const element = pane.host.querySelector("canvas");
  if (!element) throw new Error("视图里没有占位画布");
  return element;
}

async function expectSame(reference: Pane, pane: Pane) {
  const result = compareCells(await shoot(canvasOf(reference)), await shoot(canvasOf(pane)));
  expect(result.offenders).toEqual([]);
}

describe("一个设备画多个窗格", () => {
  test(
    "同一宿主的三个窗格各画各的，关掉一个后其余照常出新帧",
    { timeout: 60_000 },
    async (context) => {
      if (skip) return context.skip(skip);
      const shared = host("auto");
      const probeRef = await mountReference(probeScreen());
      const otherRef = await mountReference(otherScreen("B"));
      const a = await mount(shared, probeScreen());
      const b = await mount(shared, otherScreen("B"));
      const c = await mount(shared, probeScreen());
      // With a WebGPU adapter, one GPUDevice renders all three panes; on GPU-less machines, falls back to WebGL2 (one context per surface).
      expect(await shared.backend).toBe(presents ? "webgpu" : "webgl2");
      expect(shared.panes).toBe(3);
      await expectSame(probeRef, a);
      await expectSame(otherRef, b);
      await expectSame(probeRef, c);

      a.cleanup();
      panes.splice(panes.indexOf(a), 1);
      expect(shared.panes).toBe(2);
      otherRef.write(otherScreen("C"));
      b.write(otherScreen("C"));
      await otherRef.settle();
      await b.settle();
      await expectSame(otherRef, b);
      await expectSame(probeRef, c);
    },
  );

  test("读回已绘制的屏幕文字，不要求 Worker 额外绘制一帧", async (context) => {
    if (skip) return context.skip(skip);
    const shared = host("auto");
    const pane = await mount(shared, otherScreen("B"));
    const drawn = await pane.settle();
    const text = await pane.renderer.readText();
    expect(text).toBe(otherText("B"));
    expect(text).toContain("pane B");
    // Dev instrumentation finds panes by DOM element: accepts both the placeholder canvas and its parent container.
    expect(await readTerminalRendererText(canvasOf(pane))).toBe(text);
    expect(await readTerminalRendererText(pane.host.querySelector("canvas")!.parentElement!)).toBe(
      text,
    );
    await expect(pane.renderer.whenRendered(AbortSignal.timeout(1_000))).resolves.toMatchObject({
      seq: drawn.seq,
    });
  });
});

describe("WebGL2 回退", () => {
  test(
    "强制关掉 WebGPU 时用 WebGL2 画，探针画面与 WebGPU 画的逐格一致，改尺寸照常",
    { timeout: 60_000 },
    async (context) => {
      if (skip) return context.skip(skip);
      const fallback = host("webgl2");
      const reference = await mountReference(probeScreen());
      const pane = await mount(fallback, probeScreen());
      expect(await fallback.backend).toBe("webgl2");
      await expectSame(reference, pane);

      // Resize (like PTY resize: terminal resizes first, view follows): surface keeps the same canvas and only updates the pane's clip rect.
      for (const target of [reference, pane]) {
        target.terminal.resize(COLS, ROWS + 2);
        target.view.resize(COLS, ROWS + 2);
        target.write(otherScreen("D"));
        await target.settle();
        await shoot(canvasOf(target));
      }
      const left = await shoot(canvasOf(reference));
      const right = await shoot(canvasOf(pane));
      expect(compareCells(left, right, COLS, ROWS + 2).offenders).toEqual([]);
    },
  );
});
