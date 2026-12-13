// Single-canvas frame helpers: marker detection, title/divider sampling, and GPU context counting.
import { type Page, type Worker } from "@playwright/test";

import { decodePng } from "./png-pixels.ts";
import { captureWorkbench } from "./space-switch-frames.ts";

export type Loose = Record<string, unknown>;
export type Rgb = readonly [number, number, number];
export type Box = { x: number; y: number; width: number; height: number };
export type Image = ReturnType<typeof decodePng>;

export const pane = (id: string, terminal: string): Loose => ({
  id,
  type: "block",
  content: { terminal },
});

/** Probe color marker (probe.py `scene` mode; index 0 is t7, followed by extraTerminals in order). */
export function markerColor(index: number): Rgb {
  return [180, 50 + 42 * (index % 4), 60];
}

export const PANES = [
  { id: "pa", name: "c-a", address: "t7", color: markerColor(0) },
  { id: "pb", name: "c-b", address: "t8", color: markerColor(1) },
  { id: "pc", name: "c-c", address: "t9", color: markerColor(2) },
] as const;
export const BACKGROUND_COLOR = markerColor(3);

export const close = (a: readonly number[], b: Rgb, tolerance = 3) =>
  b.every((value, index) => Math.abs(value - (a[index] ?? 0)) <= tolerance);

/** Bounding box of each color marker in a frame (markers are 12-cell-wide, 1-row-tall solid blocks). */
export function findMarkers(image: Image, colors: readonly Rgb[]): (Box | undefined)[] {
  const bounds = colors.map(() => ({ x0: Infinity, y0: Infinity, x1: -1, y1: -1, n: 0 }));
  for (let y = 0; y < image.height; y++)
    for (let x = 0; x < image.width; x++) {
      const pixel = image.at(x, y);
      if ((pixel[0] ?? 0) < 170) continue;
      colors.forEach((color, index) => {
        if (!close(pixel, color)) return;
        const bound = bounds[index]!;
        bound.x0 = Math.min(bound.x0, x);
        bound.y0 = Math.min(bound.y0, y);
        bound.x1 = Math.max(bound.x1, x);
        bound.y1 = Math.max(bound.y1, y);
        bound.n += 1;
      });
    }
  return bounds.map((bound) =>
    bound.n >= 200
      ? {
          x: bound.x0,
          y: bound.y0,
          width: bound.x1 - bound.x0 + 1,
          height: bound.y1 - bound.y0 + 1,
        }
      : undefined,
  );
}

/**
 * Which marker edge anchors the title offset. Drag and resize anchor on the right edge, away from the divider accent line beside the marker's left edge
 * (while it was DOM chrome it trailed the canvas by a frame and covered that edge, SIGO-352; inspectDividerLine checks the line itself). Splitting narrows
 * the pane until the 12-cell marker wraps, moving its right edge: splits anchor on the left edge.
 */
export type Anchor = "left" | "right";

/**
 * Top-left corner of dark title ink (title bar text) in the header above the marker, relative to the marker's anchored top corner. Only neutral pixels count:
 * the divider accent line in the gap beside the title is not title ink.
 */
export function titleInk(image: Image, marker: Box, anchor: Anchor) {
  let left = Infinity;
  let top = Infinity;
  for (let y = Math.max(0, marker.y - 64); y < marker.y - 20; y++)
    for (let x = Math.max(0, marker.x - 12); x < Math.min(image.width, marker.x + 80); x++) {
      const [r, g, b] = image.at(x, y);
      const neutral = Math.max(r, g, b) - Math.min(r, g, b) < 40;
      if (neutral && 0.3 * r + 0.59 * g + 0.11 * b < 110) {
        left = Math.min(left, x);
        top = Math.min(top, y);
      }
    }
  const edge = anchor === "left" ? marker.x : marker.x + marker.width;
  return Number.isFinite(left) ? { dx: left - edge, dy: top - marker.y } : undefined;
}

export interface Sampling {
  frames: number;
  /** Number of frames with distinct marker positions (proves actual motion rather than a false-green static run). */
  positions: number;
  /** Stretched frames skipped (see inspectFrames). */
  stretched: number;
  torn: { frame: number; pane: string; reason: string }[];
}

/**
 * Verify frame by frame: each Pane's canvas marker and title maintain their settled-frame relative offset (+/- 1 px).
 * While the viewport resizes, Chromium may present a stretched copy of the previous frame (the whole page scaled, DOM and canvas alike): markers are then
 * not a whole number of rows tall. Such frames carry no new layout and are skipped and counted.
 */
export function inspectFrames(frames: readonly { png: Buffer }[], anchor: Anchor): Sampling {
  const colors = PANES.map(({ color }) => color);
  const images = frames.map(({ png }) => decodePng(png));
  const settled = images.at(-1);
  if (!settled) throw new Error("没有采到帧");
  const settledMarkers = findMarkers(settled, colors);
  const reference = settledMarkers.map((marker, index) => {
    const ink = marker && titleInk(settled, marker, anchor);
    if (!ink) throw new Error(`静止帧里找不到 ${PANES[index]?.name} 的色标或标题`);
    return ink;
  });
  const row = Math.min(...settledMarkers.map((marker) => marker?.height ?? Infinity));
  const positions = new Set<string>();
  const torn: Sampling["torn"] = [];
  let stretched = 0;
  images.forEach((image, frame) => {
    const markers = findMarkers(image, colors);
    if (markers.some((marker) => marker && marker.height % row !== 0)) {
      stretched += 1;
      return;
    }
    positions.add(markers.map((marker) => (marker ? `${marker.x},${marker.y}` : "-")).join("|"));
    markers.forEach((marker, index) => {
      const name = PANES[index]?.name ?? "?";
      if (!marker) {
        torn.push({ frame, pane: name, reason: "画布上没有色标" });
        return;
      }
      const ink = titleInk(image, marker, anchor);
      const expected = reference[index]!;
      if (!ink) torn.push({ frame, pane: name, reason: "色标上方没有标题" });
      else if (Math.abs(ink.dx - expected.dx) > 1 || Math.abs(ink.dy - expected.dy) > 1)
        torn.push({
          frame,
          pane: name,
          reason: `标题相对色标偏了 (${ink.dx - expected.dx}, ${ink.dy - expected.dy})`,
        });
    });
  });
  return { frames: images.length, positions: positions.size, stretched, torn };
}

export interface LineSampling {
  frames: number;
  /** Frames showing the fully opaque accent line (fade frames blend and are not matched): guards against a run that never showed it. */
  shown: number;
  torn: { frame: number; reason: string }[];
}

/**
 * Verify frame by frame while dragging the left/right divider (SIGO-352): the hovered divider's accent line keeps its settled-frame offset (+/- 1 px)
 * from the right Pane's canvas marker, i.e. it moves on the same frame as the terminal content and never lands on it. The line is sampled on the right
 * marker's middle row between the left marker's right edge and the right marker's right edge (a trailing line covers the right marker's left edge).
 */
export function inspectDividerLine(frames: readonly { png: Buffer }[], accent: Rgb): LineSampling {
  const colors = [PANES[0].color, PANES[1].color];
  const images = frames.map(({ png }) => decodePng(png));
  const line = (image: Image) => {
    const [left, right] = findMarkers(image, colors);
    if (!left || !right) return undefined;
    const y = right.y + Math.floor(right.height / 2);
    let first = Infinity;
    let last = -1;
    for (let x = left.x + left.width; x < Math.min(image.width, right.x + right.width); x++)
      if (close(image.at(x, y), accent, 12)) {
        first = Math.min(first, x);
        last = x;
      }
    return last < 0 ? { right } : { right, center: (first + last) / 2 };
  };
  const settled = images.at(-1) && line(images.at(-1)!);
  if (settled?.center === undefined) throw new Error("no divider accent line in the settled frame");
  const reference = settled.center - settled.right.x;
  const torn: LineSampling["torn"] = [];
  let shown = 0;
  images.forEach((image, frame) => {
    const found = line(image);
    if (found?.center === undefined) return;
    shown += 1;
    const drift = found.center - found.right.x - reference;
    if (Math.abs(drift) > 1)
      torn.push({ frame, reason: `accent line off the right marker by ${drift}` });
  });
  return { frames: images.length, shown, torn };
}

/** Frame-by-frame scene-switch counts: old-scene frames, new-scene frames, and intermediate frames (blank, mixed scenes, or partial markers). */
export function intermediateFrames(frames: readonly { png: Buffer }[]) {
  const colors = [...PANES.map(({ color }) => color), BACKGROUND_COLOR];
  let old = 0;
  let target = 0;
  const intermediate: number[] = [];
  frames.forEach(({ png }, frame) => {
    const seen = findMarkers(decodePng(png), colors).map(Boolean);
    const background = seen.at(-1);
    const panes = seen.slice(0, -1);
    if (!background && panes.every(Boolean)) old += 1;
    else if (background && !panes.some(Boolean)) target += 1;
    else intermediate.push(frame);
  });
  return { frames: frames.length, old, target, intermediate };
}

/** Identify the new Pane by layout identity because terminal output can contain a probe name. */
export async function newPaneBox(page: Page): Promise<Box> {
  const existingIds = PANES.map(({ id }) => id);
  const boxes = await page
    .locator('[data-layout-pane] [data-slot="pane-card"]:visible')
    .evaluateAll((cards, existingIds) => {
      const known = new Set<string>(existingIds);
      return cards
        .filter((card) => {
          const id = card.closest("[data-layout-pane]")?.getAttribute("data-layout-pane");
          return id && !known.has(id);
        })
        .map((card) => {
          const { x, y, width, height } = card.getBoundingClientRect();
          return { x, y, width, height };
        });
    }, existingIds);
  const [box, ...rest] = boxes;
  if (!box || rest.length)
    throw new Error(`Expected exactly one new Pane card, saw ${boxes.length}`);
  return box;
}

/** Fraction of pixels inside `box` that differ (any channel > 24) between the first and settled frames. */
export function regionChange(frames: readonly { png: Buffer }[], box: Box) {
  const first = frames.at(0);
  const last = frames.at(-1);
  if (!first || !last) throw new Error("没有采到帧");
  const [a, b] = [decodePng(first.png), decodePng(last.png)];
  const x0 = Math.max(0, Math.round(box.x));
  const y0 = Math.max(0, Math.round(box.y));
  const x1 = Math.min(a.width, b.width, Math.round(box.x + box.width));
  const y1 = Math.min(a.height, b.height, Math.round(box.y + box.height));
  let differ = 0;
  for (let y = y0; y < y1; y++)
    for (let x = x0; x < x1; x++) {
      const [p, q] = [a.at(x, y), b.at(x, y)];
      if (p.some((value, index) => Math.abs(value - (q[index] ?? 0)) > 24)) differ += 1;
    }
  const area = Math.max(1, (x1 - x0) * (y1 - y0));
  return differ / area;
}

/** Sample every Chromium-composited frame across an action (and wait afterward for the screen to settle). */
export async function sample(page: Page, action: () => Promise<void>) {
  const stop = await captureWorkbench(page);
  try {
    // Capture a settled frame before the action begins.
    await page.waitForTimeout(150);
    await action();
    await page.waitForTimeout(600);
  } catch (error) {
    await stop();
    throw error;
  }
  return stop();
}

/** Core grid dimensions shown in the Pane header. */
export async function paneGrid(page: Page, name: string) {
  const label = await page
    .locator('[data-slot="pane-card"]:visible')
    .filter({ hasText: name })
    .locator('[data-slot="pane-grid"]')
    .first()
    .getAttribute("aria-label");
  const [, cols, rows] = /^(\d+) columns, (\d+) rows$/.exec(label ?? "") ?? [];
  return cols && rows ? [Number(cols), Number(rows)] : undefined;
}

/** Rendered text for every Pane (including unrendered Panes in background Tabs). */
export async function screenTexts(page: Page) {
  return page.evaluate(async () => {
    const host = Reflect.get(window, "sigoTerminalScreen") as {
      screenText(element: Element): Promise<string | undefined>;
    };
    return Promise.all(
      [...document.querySelectorAll("canvas[data-surface-pane]")].map((marker) =>
        host.screenText(marker),
      ),
    );
  });
}

/** Top-left of row 2 from the viewport grid origin (8px padding): where the color marker should appear. */
export async function expectedMarkers(page: Page) {
  return page.evaluate(() =>
    Object.fromEntries(
      [...document.querySelectorAll<HTMLElement>(".terminal-viewport")]
        .filter((viewport) => viewport.clientWidth)
        .map((viewport) => {
          const box = viewport.getBoundingClientRect();
          return [
            viewport.dataset.sceneAddress,
            {
              x: Math.round(box.left + viewport.clientLeft + 8),
              y: Math.round(box.top + viewport.clientTop + 8 + 16),
            },
          ];
        }),
    ),
  );
}

export async function markersOnScreen(page: Page, colors: readonly Rgb[]) {
  const shot = decodePng(await page.screenshot());
  return findMarkers(shot, colors).map((box) => box && { x: box.x, y: box.y });
}

/** Cell size of a split Pane (placeholder canvas dimensions divided by cols/rows from the header). */
export async function cellSize(page: Page, address: string) {
  return page.evaluate((address) => {
    const viewport = [
      ...document.querySelectorAll<HTMLElement>(
        `.terminal-viewport[data-scene-address="${address}"]`,
      ),
    ].find((element) => element.clientWidth > 0 && !element.closest("[data-layer-hidden]"));
    const marker = viewport?.querySelector("canvas[data-surface-pane]");
    const label = viewport
      ?.closest('[data-slot="pane-card"]')
      ?.querySelector('[data-slot="pane-grid"]')
      ?.getAttribute("aria-label");
    const [, cols, rows] = /^(\d+) columns, (\d+) rows$/.exec(label ?? "") ?? [];
    if (!marker || !cols || !rows) return undefined;
    const box = marker.getBoundingClientRect();
    return { width: box.width / Number(cols), height: box.height / Number(rows) };
  }, address);
}

/** CSS pixel box covering `cols` columns and `rows` rows from the top-left of the Pane grid area. */
export async function cellBox(
  page: Page,
  viewport: string,
  cell: { width: number; height: number },
  cols: number,
  rows: number,
) {
  // Workbench tabs stay mounted; measure the active canvas.
  const box = await page
    .locator(viewport)
    .locator("canvas[data-surface-pane]")
    .evaluateAll((canvases) => {
      const shown = canvases.find((canvas) => !canvas.closest("[data-layer-hidden]"));
      const rect = shown?.getBoundingClientRect();
      return rect && { x: rect.x, y: rect.y };
    });
  if (!box) return undefined;
  return {
    x: Math.round(box.x),
    y: Math.round(box.y),
    width: Math.round(cell.width * cols),
    height: Math.round(cell.height * rows),
  };
}

/** Classify screenshot pixels into marker, ink (dark text), or background, and return the pixel-class mismatch ratio between two shots. */
export function inkMismatch(a: Image, b: Image, marker: Rgb) {
  const kind = (pixel: readonly number[]) => {
    if (close(pixel, marker, 24)) return 2;
    const [r = 0, g = 0, bl = 0] = pixel;
    return 0.3 * r + 0.59 * g + 0.11 * bl < 140 ? 1 : 0;
  };
  const width = Math.min(a.width, b.width);
  const height = Math.min(a.height, b.height);
  let differ = 0;
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) if (kind(a.at(x, y)) !== kind(b.at(x, y))) differ += 1;
  return { differ, ratio: differ / (width * height), size: [a.width, a.height, b.width, b.height] };
}

/** Wrap getContext to record each GPU context kind requested in this realm (installed via init script on the page and evaluate in Workers). */
export function countGpuContexts() {
  const scope = globalThis as unknown as { sigoGpuContexts?: string[] };
  if (scope.sigoGpuContexts) return;
  const seen: string[] = [];
  scope.sigoGpuContexts = seen;
  const gpuKinds = new Set(["webgl", "webgl2", "experimental-webgl", "webgpu"]);
  for (const owner of [
    typeof HTMLCanvasElement === "undefined" ? undefined : HTMLCanvasElement.prototype,
    typeof OffscreenCanvas === "undefined" ? undefined : OffscreenCanvas.prototype,
  ]) {
    if (!owner) continue;
    const original = owner.getContext as (this: unknown, ...args: unknown[]) => unknown;
    Object.defineProperty(owner, "getContext", {
      configurable: true,
      writable: true,
      value: function getContext(this: unknown, ...args: unknown[]) {
        const context = original.apply(this, args);
        const kind = String(args[0]);
        if (context && gpuKinds.has(kind)) seen.push(kind);
        return context;
      },
    });
  }
}

/**
 * Count GL contexts: install counter via page init script and on each Worker as it spawns, holding the renderer wasm request until patched (contexts are created after wasm loads, so none are missed).
 */
export async function watchGpuContexts(page: Page) {
  await page.addInitScript(countGpuContexts);
  const patches = new Map<Worker, Promise<void>>();
  page.on("worker", (worker) => {
    patches.set(
      worker,
      worker.evaluate(countGpuContexts).catch(() => undefined),
    );
  });
  await page.route(/sigo_terminal_renderer_bg-[^/]*\.wasm$/, async (route) => {
    await Promise.all(patches.values());
    await route.continue();
  });
  return async () => {
    const read = () =>
      (globalThis as unknown as { sigoGpuContexts?: string[] }).sigoGpuContexts ?? [];
    const lists = [
      await page.evaluate(read),
      ...(await Promise.all(page.workers().map((worker) => worker.evaluate(read).catch(() => [])))),
    ];
    return lists.flat();
  };
}

/**
 * Record the visible DOM pane title opacities in the same task the stage hands title bars to the canvas (`data-canvas-chrome` appears), before any
 * frame renders. Reading them later through a CDP round trip can land after a frame has advanced a running transition, hiding a DOM ink that fades
 * instead of switching (SIGO-366: under Reduce Motion every property transitions for 0.01ms, so a late canvas switch read in the same frame still
 * showed opacity 1 on hosted macOS CI).
 */
export function recordChromeHandover() {
  const scope = globalThis as unknown as { sigoChromeHandover?: string[] };
  new MutationObserver((records, observer) => {
    for (const record of records) {
      const stage = record.target;
      if (!(stage instanceof HTMLElement) || !stage.hasAttribute("data-canvas-chrome")) continue;
      observer.disconnect();
      scope.sigoChromeHandover = [
        ...stage.querySelectorAll<HTMLElement>('[data-slot="pane-card"] [data-slot="pane-title"]'),
      ]
        .filter((title) => title.checkVisibility())
        .map((title) => getComputedStyle(title).opacity);
      return;
    }
  }).observe(document, {
    subtree: true,
    attributes: true,
    attributeFilter: ["data-canvas-chrome"],
  });
}
