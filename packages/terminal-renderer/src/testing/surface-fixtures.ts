// Shared fixtures for the single-surface browser acceptance tests: packed frames, probe look, token chrome,
// screenshot pixel helpers, and surface hosts.
import { ScreenWriter, type PackedFrame } from "@sigo/terminal-vt/screen";
import { page } from "vitest/browser";

import type {
  ChromeTokens,
  PaneChrome,
  TerminalRenderer,
  TerminalRendererHost,
  TerminalRendererLook,
} from "../client.ts";
import { createTestHost, loadProbeFonts, PROBE_FONT, prerequisites, shoot } from "./panes.ts";
import type { Pixels } from "./panes.ts";

const cleanups: (() => void)[] = [];

/** Load probe fonts and report whether this browser can run the suite. */
export async function prepareSurfaceSuite(): Promise<string | undefined> {
  await page.viewport(800, 400);
  const skip = await prerequisites();
  await loadProbeFonts();
  return skip;
}

export function registerCleanup(cleanup: () => void): void {
  cleanups.push(cleanup);
}

export function disposeSurfaceSuite(): void {
  for (const cleanup of cleanups.splice(0).toReversed()) cleanup();
}

export const COLS = 8;
export const ROWS = 2;
export const CELL = { width: 10, height: 20 };

export function frame(lines: readonly string[]): PackedFrame {
  const cells = new Uint32Array(COLS * ROWS * 4);
  lines.forEach((line, y) => {
    for (let x = 0; x < line.length && x < COLS; x += 1)
      cells[(y * COLS + x) * 4] = line.codePointAt(x) ?? 0;
  });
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

export function look(background: number): TerminalRendererLook {
  return {
    cols: COLS,
    rows: ROWS,
    cellWidth: CELL.width,
    cellHeight: CELL.height,
    baseline: 15,
    dpr: window.devicePixelRatio || 1,
    fontFamily: PROBE_FONT,
    fontSize: 15,
    foreground: 0xe8e8e8,
    background,
    cursor: 0xffcc00,
    palette: Array.from({ length: 16 }, () => 0),
    cursorStyle: "block",
    focused: false,
    cursorBlink: false,
    selectionBackground: 0x334455,
    selectionForeground: 0xffffff,
  };
}

export const RED = 0x802020;
export const BLUE = 0x203080;

export interface Rgba {
  readonly r: number;
  readonly g: number;
  readonly b: number;
  readonly alpha: number;
}

export const rgb = (value: number): Rgba => ({
  r: (value >> 16) & 255,
  g: (value >> 8) & 255,
  b: value & 255,
  alpha: 1,
});

/** Distinct token colors so each chrome element is identifiable in screenshots. */
export const CHROME_TOKENS: ChromeTokens = {
  fontFamily: "sans-serif",
  fonts: {
    title: { size: 13, lineHeight: 18, weight: 600 },
    subtitle: { size: 13, lineHeight: 18, weight: 400 },
    caption: { size: 11, lineHeight: 16, weight: 400 },
  },
  colors: {
    cardFocused: rgb(0x2a3b4c),
    card: rgb(0x223344),
    rule: rgb(0x102030),
    title: rgb(0xf0f0f0),
    titleMuted: rgb(0x909090),
    subtitle: rgb(0xb0b0b0),
    caption: rgb(0xa0a0a0),
    iconMuted: rgb(0x808080),
    iconStrong: rgb(0xffffff),
    menu: rgb(0xe0e0e0),
    attention: rgb(0xff3030),
    active: rgb(0xffb000),
    done: rgb(0x30d070),
    danger: rgb(0xff3030),
    ground: rgb(0x000000),
    offline: rgb(0x909090),
    divider: rgb(0x00c0ff),
  },
  metrics: {
    headerHeight: 32,
    rule: 1,
    padStart: 14,
    padEnd: 8,
    gap: 8,
    trailingGap: 6,
    icon: 16,
    statusBox: 16,
    dot: 6,
    exitedIcon: 12,
    offlineDot: 8,
    menuBox: 24,
    menuIcon: 14,
    radius: 16,
    dividerLine: 2,
    dragDim: 0.55,
  },
};

export const TITLE_BAR: PaneChrome = {
  focused: true,
  title: "Build",
  icon: {
    vector: {
      key: "square",
      viewBox: [0, 0, 16, 16],
      layers: [{ path: "M0 0H16V16H0Z", fill: rgb(0xff0000) }],
    },
    tone: "brand",
  },
  status: "done",
  muted: false,
  menu: true,
};

/** `over` composited onto `base` at opacity `alpha`. */
export function mix(base: number, over: number, alpha: number): number {
  const channel = (shift: number): number =>
    Math.round(((base >> shift) & 255) * (1 - alpha) + ((over >> shift) & 255) * alpha);
  return (channel(16) << 16) | (channel(8) << 8) | channel(0);
}

export function host(backend: "auto" | "webgl2"): TerminalRendererHost {
  const created = createTestHost(backend);
  registerCleanup(() => created.dispose());
  return created;
}

export function rgbAt(image: Pixels, x: number, y: number, container: Element): number {
  const scale = image.width / container.getBoundingClientRect().width;
  const at = (Math.round(y * scale) * image.width + Math.round(x * scale)) * 4;
  return (
    ((image.data[at] ?? 0) << 16) | ((image.data[at + 1] ?? 0) << 8) | (image.data[at + 2] ?? 0)
  );
}

/** Number of pixels in the region differing noticeably from background (ink). */
export function ink(
  image: Pixels,
  box: { x: number; y: number; width: number; height: number },
  container: Element,
  background: number,
): number {
  let count = 0;
  for (let y = box.y; y < box.y + box.height; y += 1)
    for (let x = box.x; x < box.x + box.width; x += 1)
      if (!near(rgbAt(image, x, y, container), background)) count += 1;
  return count;
}

export function near(actual: number, expected: number): boolean {
  const channels = (value: number): number[] => [
    (value >> 16) & 255,
    (value >> 8) & 255,
    value & 255,
  ];
  const a = channels(actual);
  return channels(expected).every((value, index) => Math.abs(value - (a[index] ?? 0)) <= 3);
}

export interface SurfacePaneFixture {
  readonly renderer: TerminalRenderer;
  readonly writer: ScreenWriter;
}

export interface MountedSurface {
  readonly gpu: TerminalRendererHost;
  readonly surface: ReturnType<TerminalRendererHost["createSurface"]>;
  readonly container: HTMLDivElement;
  readonly a: SurfacePaneFixture;
  readonly b: SurfacePaneFixture;
}

export async function mountSurface(backend: "auto" | "webgl2"): Promise<MountedSurface> {
  const gpu = host(backend);
  const container = document.createElement("div");
  Object.assign(container.style, {
    position: "fixed",
    left: "0",
    top: "0",
    width: "600px",
    height: "300px",
    background: "#ffffff",
  });
  document.body.append(container);
  registerCleanup(() => container.remove());
  const surface = gpu.createSurface();
  registerCleanup(() => surface.dispose());
  surface.attach(container);
  const panes = [RED, BLUE].map((background, index) => {
    const slot = document.createElement("div");
    container.append(slot);
    const renderer = surface.createRenderer({ report: true });
    registerCleanup(() => renderer.dispose());
    renderer.attach(slot);
    renderer.configure(look(background));
    const writer = new ScreenWriter(COLS, ROWS);
    writer.publish(frame([index ? "pane B" : "pane A", "single"]), "");
    renderer.attachScreen(writer.buffer);
    return { renderer, writer };
  });
  const [a, b] = panes;
  if (!a || !b) throw new Error("缺窗格");
  return { gpu, surface, container, a, b };
}

export const CONFIGS = [{ backend: "auto" }, { backend: "webgl2" }] as const;

export interface DrawCounter {
  count: number;
  restore: () => void;
}

/** Count canvas submissions: `queue.submit` for WebGPU, draw calls for WebGL2. */
export function countDraws(): DrawCounter {
  const counter: DrawCounter = { count: 0, restore: () => undefined };
  const restores: (() => void)[] = [];
  const wrap = (proto: object | undefined, name: string) => {
    if (!proto) return;
    const original = Reflect.get(proto, name) as unknown;
    if (typeof original !== "function") return;
    Reflect.set(proto, name, function (this: unknown, ...args: unknown[]) {
      counter.count += 1;
      return Reflect.apply(original, this, args);
    });
    restores.push(() => Reflect.set(proto, name, original));
  };
  wrap(globalThis.GPUQueue?.prototype, "submit");
  for (const name of ["drawArrays", "drawElements", "drawArraysInstanced", "drawElementsInstanced"])
    wrap(globalThis.WebGL2RenderingContext?.prototype, name);
  counter.restore = () => {
    for (const restore of restores) restore();
  };
  return counter;
}

export { shoot };
