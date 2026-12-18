// Browser test fixtures: mount a terminal view (rendering on this package's single-surface renderer) and capture pixel screenshots.
// Terminal state comes from in-thread wasm libghostty-vt (VtTestTerminal from @sigo/terminal-view/testing), written to the
// screen SAB that the renderer reads directly (ADR-0028). Uses only public APIs: mountTerminalView (model/renderer options)
// from @sigo/terminal-view and this package's client.
import { mountTerminalView } from "@sigo/terminal-view";
import type { TerminalAppearanceUpdate, TerminalView } from "@sigo/terminal-view";
import { VtTestTerminal } from "@sigo/terminal-view/testing";
import { inject } from "vitest";
import { commands, page } from "vitest/browser";

import { createTerminalRendererHost } from "../client.ts";
import type {
  RenderedEvent,
  RendererBackendPreference,
  TerminalRenderer,
  TerminalRendererHost,
  TerminalRendererSurface,
} from "../client.ts";
import { loadVt } from "./vt.ts";

declare module "vitest" {
  export interface ProvidedContext {
    perfUpdate: boolean;
    evidenceDir: string;
    ci: boolean;
  }
}

/** Test theme: all 16 colors defined, with foreground, background, and cursor well separated. */
export const PROBE_THEME = {
  background: "#101418",
  foreground: "#e8e8e8",
  cursor: "#ffcc00",
  black: "#000000",
  red: "#e06c75",
  green: "#98c379",
  yellow: "#e5c07b",
  blue: "#61afef",
  magenta: "#c678dd",
  cyan: "#56b6c2",
  white: "#dcdfe4",
  brightBlack: "#5c6370",
  brightRed: "#ff7a85",
  brightGreen: "#b5e890",
  brightYellow: "#ffd68a",
  brightBlue: "#7cc4ff",
  brightMagenta: "#de9bff",
  brightCyan: "#72d6e2",
  brightWhite: "#ffffff",
} as const;

/**
 * Test terminal font: JetBrains Mono (same file bundled in the renderer), registered via @font-face on the page so
 * cell metrics match the renderer's glyphs from the exact same font.
 */
export const PROBE_FONT = '"JetBrains Mono", monospace';

const PROBE_FONT_FILES = [
  ["JetBrainsMono-Regular.ttf", "400", "normal"],
  ["JetBrainsMono-Bold.ttf", "700", "normal"],
  ["JetBrainsMono-Italic.ttf", "400", "italic"],
  ["JetBrainsMono-BoldItalic.ttf", "700", "italic"],
] as const;

let probeFonts: Promise<void> | undefined;

/** Register and load all four JetBrains Mono styles on the page (once). */
export function loadProbeFonts(): Promise<void> {
  probeFonts ??= (async () => {
    const style = document.createElement("style");
    style.textContent = PROBE_FONT_FILES.map(
      ([file, weight, fontStyle]) =>
        `@font-face { font-family: "JetBrains Mono"; src: url("${new URL(`../../../../crates/sigo-terminal-renderer/fonts/${file}`, import.meta.url).href}"); font-weight: ${weight}; font-style: ${fontStyle}; }`,
    ).join("\n");
    document.head.append(style);
    await Promise.all(
      PROBE_FONT_FILES.map(([, weight, fontStyle]) =>
        document.fonts.load(`${fontStyle} ${weight} 16px "JetBrains Mono"`),
      ),
    );
  })();
  return probeFonts;
}

export const PROBE_APPEARANCE: TerminalAppearanceUpdate = {
  fontFamily: PROBE_FONT,
  fontSize: 16,
  cursorBlink: false,
  theme: PROBE_THEME,
};

function decodeBase64(text: string): ArrayBuffer {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes.buffer;
}

/**
 * Prerequisites for running this test suite: cross-origin isolation (screen SAB) and renderer availability (WebGPU
 * adapter or WebGL2 fallback, SIGO-187). Returns a skip reason if unmet. On CI, missing cross-origin isolation fails
 * immediately; headless CI machines without a WebGPU adapter run on WebGL2 (software rasterization) as usual.
 */
export async function prerequisites(): Promise<string | undefined> {
  if (!crossOriginIsolated) {
    const reason = "页面没有跨源隔离，用不了屏幕 SAB";
    if (inject("ci")) throw new Error(`CI 上渲染器测试的前提不满足：${reason}`);
    return reason;
  }
  const host = testHost();
  const probe = host.createSurface();
  const backend = await host.backend;
  probe.dispose();
  return backend ? undefined : "没有 WebGPU 适配器，也没有 WebGL2";
}

export interface Pane {
  /** Container for the terminal view (holds the pane's placeholder canvas sized to the grid; screenshots crop to it). */
  readonly host: HTMLElement;
  readonly view: TerminalView;
  readonly terminal: VtTestTerminal;
  readonly renderer: TerminalRenderer;
  /** Surface hosting this pane (one per pane). */
  readonly surface: TerminalRendererSurface;
  /** Current `<canvas>` of the surface (pixel dimensions scaled by DPR; replaced when enlarged or when DPR changes). */
  surfaceCanvas(): HTMLCanvasElement;
  /** Write VT output: parse, publish to the screen SAB, and refresh the view (just as the workbench receives a new frame). */
  write(text: string): void;
  /** Wait for the renderer to finish drawing the next frame (GPU completed) and return its timing report. Re-layouts surface if pane moved. */
  settle(): Promise<RenderedEvent>;
  cleanup(): void;
}

/** Renderer host running from source (uses core.ts directly instead of built artifacts). */
export function createTestHost(backend: RendererBackendPreference = "auto"): TerminalRendererHost {
  return createTerminalRendererHost({
    backend,
    loadCore: () => import("../core.ts").then((module) => module.renderer),
  });
}

let sharedTestHost: TerminalRendererHost | undefined;

/** Default shared test host (all tests on the page share one renderer module, matching the workbench). */
export function testHost(): TerminalRendererHost {
  sharedTestHost ??= createTestHost();
  return sharedTestHost;
}

/**
 * Mount a terminal view backed by the renderer (WebGPU or WebGL2 fallback). Each pane gets its own surface positioned
 * at the top-left of the outer wrapper (which clips overflow); the clip rect matches the placeholder canvas position in the view.
 */
export async function mountPane(options: {
  cols: number;
  rows: number;
  appearance?: TerminalAppearanceUpdate;
  /** Which renderer host to use; defaults to the shared test host (one renderer module, one GPU device). */
  host?: TerminalRendererHost;
  /** Initial VT text written before mounting. */
  initial?: string;
}): Promise<Pane> {
  await loadProbeFonts();
  const vt = await loadVt();
  const frame = document.createElement("div");
  Object.assign(frame.style, {
    position: "relative",
    display: "inline-block",
    margin: "4px",
    overflow: "hidden",
    verticalAlign: "top",
  } satisfies Partial<CSSStyleDeclaration>);
  const host = document.createElement("div");
  frame.append(host);
  document.body.append(frame);
  const terminal = new VtTestTerminal(vt.runtime, options.cols, options.rows);
  if (options.initial) terminal.write(options.initial);
  const surface = (options.host ?? testHost()).createSurface();
  surface.attach(frame);
  const renderer = surface.createRenderer({ report: true });
  renderer.attachScreen(terminal.buffer);
  terminal.onReplace = (buffer) => renderer.attachScreen(buffer);
  const view = mountTerminalView(host, {
    cols: options.cols,
    rows: options.rows,
    appearance: options.appearance ?? PROBE_APPEARANCE,
    model: terminal.model,
    renderer,
  });
  let placed = "";
  /** Re-layout the surface to match the placeholder canvas's current position (skipped if unchanged). */
  const place = () => {
    const marker = host.querySelector("canvas[data-surface-pane]");
    if (!marker) return;
    const outer = frame.getBoundingClientRect();
    const inner = marker.getBoundingClientRect();
    const clip = {
      x: inner.left - outer.left,
      y: inner.top - outer.top,
      width: inner.width,
      height: inner.height,
    };
    const key = `${clip.x},${clip.y},${clip.width},${clip.height},${window.devicePixelRatio}`;
    if (key === placed) return;
    placed = key;
    surface.layout({
      width: outer.width,
      height: outer.height,
      panes: [{ renderer, clip, origin: { x: 0, y: 0 } }],
    });
  };
  place();
  const status = await renderer.status;
  if (status.kind !== "ready") throw new Error(`渲染器不可用：${status.reason}`);
  return {
    host,
    view,
    terminal,
    renderer,
    surface,
    surfaceCanvas() {
      const canvas = frame.querySelector<HTMLCanvasElement>("canvas[data-terminal-surface]");
      if (!canvas) throw new Error("单画布还没有画布");
      return canvas;
    },
    write(text) {
      terminal.write(text);
      view.refresh();
    },
    settle() {
      place();
      return renderer.whenRendered();
    },
    cleanup() {
      view.dispose();
      renderer.dispose();
      surface.dispose();
      terminal.free();
      frame.remove();
    },
  };
}

export function nextFrames(count: number): Promise<void> {
  return new Promise((resolve) => {
    const step = (left: number) => {
      if (left === 0) resolve();
      else requestAnimationFrame(() => step(left - 1));
    };
    step(count);
  });
}

export interface Pixels {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8ClampedArray;
}

/**
 * Capture the actual presented pixels of an element (composited result, consistent across WebGPU and 2D canvases).
 * Captures the full viewport and crops by element bounds: Playwright WebKit element screenshots cannot capture
 * WebGPU canvases (always white), whereas full-page screenshots work.
 */
export async function shoot(element: Element): Promise<Pixels> {
  const base64 = await page.screenshot({ save: false });
  const blob = new Blob([decodeBase64(base64)], { type: "image/png" });
  const bitmap = await createImageBitmap(blob);
  const scale = bitmap.width / window.innerWidth;
  const rect = element.getBoundingClientRect();
  const width = Math.round(rect.width * scale);
  const height = Math.round(rect.height * scale);
  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext("2d");
  if (!context) throw new Error("取不到 2d 上下文");
  context.drawImage(bitmap, -Math.round(rect.x * scale), -Math.round(rect.y * scale));
  return { width, height, data: context.getImageData(0, 0, width, height).data };
}

/** Combine two screenshots side by side into a PNG in the evidence directory; no-op when SIGO_EVIDENCE_DIR is unset. */
export async function saveSideBySide(name: string, left: Pixels, right: Pixels): Promise<void> {
  const dir = inject("evidenceDir");
  if (!dir) return;
  const gap = 8;
  const canvas = new OffscreenCanvas(
    left.width + gap + right.width,
    Math.max(left.height, right.height),
  );
  const context = canvas.getContext("2d");
  if (!context) return;
  context.fillStyle = "#808080";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.putImageData(new ImageData(new Uint8ClampedArray(left.data), left.width), 0, 0);
  context.putImageData(
    new ImageData(new Uint8ClampedArray(right.data), right.width),
    left.width + gap,
    0,
  );
  const blob = await canvas.convertToBlob({ type: "image/png" });
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  await commands.writeFile(`${dir}/${name}.png`, btoa(binary), { encoding: "base64" });
}
