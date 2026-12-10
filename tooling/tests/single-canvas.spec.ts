import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Page, type Worker } from "@playwright/test";

import { evidenceDir, layoutRpc, startCore } from "./core-fixture.ts";
import { startLocalEnvironment, type LocalEnvironment } from "./local-environment.ts";
import { LANES, requirePerfLane } from "./perf-lane.ts";
import { decodePng } from "./png-pixels.ts";
import { captureWorkbench } from "./space-switch-frames.ts";

// SIGO-286 (ADR-0028): When loopback pages use local presentation, a single canvas in the main stage renders all Panes, while cards and split dividers are positioned by the client layout engine.
// Isolated real core: each probe terminal draws a distinct color marker on row 2 (sceneMarkers); the relative offset between the canvas marker and the pane title
// must remain invariant in every frame -- any mismatch during divider drag, window resize, or split means title bar and terminal content are out of frame sync.
// Pane title bars are painted on the single canvas next to the panes (SIGO-303): the DOM title bar keeps layout and semantics only, its ink is transparent.
// PTY cols/rows trust only the probe.
// Rendering commits only on the main thread (ADR-0028); there is no render Worker in the page.
// SIGO-292: Run the same assertions again when forcing the WebGL2 backend (`sigo:debug:render-backend`), and count all GL contexts created across the page and Workers:
// single canvas, single context -- switching Tabs, splitting, or resizing creates no additional contexts.

test.setTimeout(240_000);

const hc = process.env.SIGO_TEST_HC;

// Frame-by-frame sampling requires real GPU compositing; headless Chromium falls back to software rendering (~100 ms+ per frame) by default.
test.use({
  launchOptions: {
    args: [
      "--enable-unsafe-webgpu",
      ...(process.platform === "darwin" ? ["--use-angle=metal"] : []),
      "--ignore-gpu-blocklist",
      "--enable-gpu",
    ],
  },
});

type Loose = Record<string, unknown>;
type Rgb = readonly [number, number, number];
type Box = { x: number; y: number; width: number; height: number };
type Image = ReturnType<typeof decodePng>;

const pane = (id: string, terminal: string): Loose => ({
  id,
  type: "block",
  content: { terminal },
});

/** Probe color marker (probe.py `scene` mode; index 0 is t7, followed by extraTerminals in order). */
function markerColor(index: number): Rgb {
  return [180, 50 + 42 * (index % 4), 60];
}

const PANES = [
  { id: "pa", name: "c-a", address: "t7", color: markerColor(0) },
  { id: "pb", name: "c-b", address: "t8", color: markerColor(1) },
  { id: "pc", name: "c-c", address: "t9", color: markerColor(2) },
] as const;
const BACKGROUND_COLOR = markerColor(3);

const close = (a: readonly number[], b: Rgb, tolerance = 3) =>
  b.every((value, index) => Math.abs(value - (a[index] ?? 0)) <= tolerance);

/** Bounding box of each color marker in a frame (markers are 12-cell-wide, 1-row-tall solid blocks). */
function findMarkers(image: Image, colors: readonly Rgb[]): (Box | undefined)[] {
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
type Anchor = "left" | "right";

/**
 * Top-left corner of dark title ink (title bar text) in the header above the marker, relative to the marker's anchored top corner. Only neutral pixels count:
 * the divider accent line in the gap beside the title is not title ink.
 */
function titleInk(image: Image, marker: Box, anchor: Anchor) {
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

interface Sampling {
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
function inspectFrames(frames: readonly { png: Buffer }[], anchor: Anchor): Sampling {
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

interface LineSampling {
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
function inspectDividerLine(frames: readonly { png: Buffer }[], accent: Rgb): LineSampling {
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
function intermediateFrames(frames: readonly { png: Buffer }[]) {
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
async function newPaneBox(page: Page): Promise<Box> {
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
function regionChange(frames: readonly { png: Buffer }[], box: Box) {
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
async function sample(page: Page, action: () => Promise<void>) {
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
async function paneGrid(page: Page, name: string) {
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
async function screenTexts(page: Page) {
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
async function expectedMarkers(page: Page) {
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

async function markersOnScreen(page: Page, colors: readonly Rgb[]) {
  const shot = decodePng(await page.screenshot());
  return findMarkers(shot, colors).map((box) => box && { x: box.x, y: box.y });
}

/** Cell size of a split Pane (placeholder canvas dimensions divided by cols/rows from the header). */
async function cellSize(page: Page, address: string) {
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
async function cellBox(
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
function inkMismatch(a: Image, b: Image, marker: Rgb) {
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
function countGpuContexts() {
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
async function watchGpuContexts(page: Page) {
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
function recordChromeHandover() {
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

const BACKENDS = ["auto", "webgl2"] as const;

for (const backend of BACKENDS)
  for (const { perf, tag } of LANES) {
    const variant = backend === "webgl2" ? "main-webgl2" : "main";
    test(`单画布（${backend === "webgl2" ? "强制 WebGL2" : "WebGPU 优先"}）：多窗格同画布，拖分隔线、缩窗口、拆分逐帧采样，后台标签的终端跟着窗口改行列${tag}`, async ({
      page,
    }) => {
      test.skip(!hc, "需要 SIGO_TEST_HC：PTY 行列与色标要真实 core");
      requirePerfLane(perf);
      const root = mkdtempSync("/tmp/hb-canvas-");
      let core: Awaited<ReturnType<typeof startCore>> | undefined;
      let local: LocalEnvironment | undefined;
      const evidence = evidenceDir(backend === "webgl2" ? "SIGO-292" : "SIGO-286");
      try {
        core = await startCore(join(root, "core"), "c-a", undefined, {
          extraTerminals: ["c-b", "c-c", "c-d"],
          sceneMarkers: true,
        });
        const { probeExtra } = core;
        if (!probeExtra) throw new Error("隔离 core 没起额外终端");
        const probeBackground = () => probeExtra(2);
        const reply = await layoutRpc(core.socketPath, "doc.set", {
          version: 0,
          value: {
            spaces: [
              {
                id: "sp",
                name: "单画布",
                folder: "",
                tabs: [
                  {
                    id: "tab-a",
                    name: "分屏",
                    root: {
                      id: "col",
                      type: "column",
                      children: [
                        {
                          id: "row",
                          type: "row",
                          children: PANES.slice(0, 2).map(({ id, address }) => pane(id, address)),
                        },
                        pane(PANES[2].id, PANES[2].address),
                      ],
                    },
                  },
                  { id: "tab-b", name: "后台", root: pane("pd", "t10") },
                ],
              },
            ],
          },
        });
        expect(reply.result).toEqual({ version: 1 });
        local = await startLocalEnvironment({ root, coreSocket: core.socketPath });
        const gpuContexts = await watchGpuContexts(page);
        await page.addInitScript(recordChromeHandover);
        await page.addInitScript((backend) => {
          localStorage.setItem("sigo:debug:render-backend", backend);
        }, backend);
        await page.setViewportSize({ width: 1200, height: 800 });
        await local.signIn(page);
        await page.goto(local.href);
        await page
          .locator('[data-slot="sidebar-spaces"] [data-slot="space-row"]')
          .filter({ hasText: "单画布" })
          .click();
        const stage = page.locator(".workspace-stage");
        await expect(stage).toHaveAttribute("data-canvas-stage", "");
        if (backend === "webgl2")
          await expect(stage).toHaveAttribute("data-canvas-backend", "webgl2");
        await expect(page.locator('[data-slot="pane-card"]:visible')).toHaveCount(3);
        // The three visible Panes render the probe's first screen. Only the shown Tab has DOM (ADR-0049): the background Tab's
        // terminal stays mounted in the runtime with no card or placeholder canvas in the document.
        await expect
          .poll(async () => (await screenTexts(page)).filter((text) => text?.includes("KEYS[]")))
          .toHaveLength(3);
        await expect(page.locator('[data-slot="pane-card"]')).toHaveCount(3);
        await expect(page.locator(".workspace-tree")).toHaveCount(1);

        // Rendering commits on the main thread: page has only parse/channel workers and no render Worker (SIGO-282 A8).
        for (const worker of page.workers())
          expect(worker.url(), "页面里只应有本地 VT 的通道与解析 worker").toMatch(
            /\/(channel|parse)-worker-[^/]*\.js$/,
          );

        // Single canvas: main stage holds only one surface canvas plus transparent Pane placeholders, no per-Pane canvas.
        expect(await stage.locator("canvas[data-terminal-surface]").count()).toBe(1);
        expect(
          await stage
            .locator("canvas:not([data-terminal-surface]):not([data-surface-pane])")
            .count(),
        ).toBe(0);

        // Title bars come from the canvas (SIGO-303): once it shows them, the DOM title text is transparent, so the title ink sampled below is the canvas copy.
        await expect(stage).toHaveAttribute("data-canvas-chrome", "");
        // The switch is atomic: in the very task the canvas takes the title bars over, the DOM title ink is already transparent (no frame shows both).
        expect(
          await page.evaluate(
            () => (globalThis as unknown as { sigoChromeHandover?: string[] }).sigoChromeHandover,
          ),
          "DOM titles must already be transparent in the task the canvas takes the title bars over",
        ).toEqual(["0", "0", "0"]);
        expect(
          await page
            .locator('[data-slot="pane-card"]:visible [data-slot="pane-title"]')
            .evaluateAll((titles) => titles.map((title) => getComputedStyle(title).opacity)),
        ).toEqual(["0", "0", "0"]);
        // A theme switch repaints the canvas title bars: the backdrop pixel beside the title follows the card's new background (under Reduce Motion the
        // switch is a 0.01ms transition, so the repaint must wait for it to settle rather than snapshot the start value).
        const head = page
          .locator('[data-slot="pane-card"]:visible [data-slot="pane-card-head"]')
          .first();
        const backdrop = async () => {
          const box = await head.boundingBox();
          if (!box) throw new Error("量不到标题栏");
          const png = await page.screenshot({
            clip: {
              x: Math.round(box.x + box.width * 0.6),
              y: Math.round(box.y + 4),
              width: 1,
              height: 1,
            },
          });
          const card = await head.evaluate(
            (element) =>
              getComputedStyle(element.closest('[data-slot="pane-card"]')!).backgroundColor,
          );
          return { pixel: decodePng(png).at(0, 0), card };
        };
        for (const dark of [true, false]) {
          // Switch through the system color scheme the appearance store follows (theme "system"), not by toggling `.dark` behind its back.
          await page.emulateMedia({ colorScheme: dark ? "dark" : "light" });
          await expect(page.locator("html")).toHaveClass(dark ? /\bdark\b/ : /^(?!.*\bdark\b)/);
          await expect
            .poll(
              async () => {
                const { pixel, card } = await backdrop();
                const [r = -1, g = -1, b = -1] = card.match(/\d+/g)?.map(Number) ?? [];
                return close(pixel, [r, g, b]);
              },
              `${dark ? "dark" : "light"} 主题下画布标题栏底色应跟随卡片`,
            )
            .toBe(true);
        }

        // Screenshot check: all three Panes draw their markers on row 2 of their viewport grid origins (pixels match DOM geometry), while the background Tab draws nothing.
        const expected = await expectedMarkers(page);
        await expect
          .poll(() => markersOnScreen(page, [...PANES.map(({ color }) => color), BACKGROUND_COLOR]))
          .toEqual([...PANES.map(({ address }) => expected[address]), undefined]);
        await page.screenshot({ path: join(evidence, `single-canvas-${variant}.png`) });

        // Briefly switch to the other Tab (this device takes control of t10 at the Pane size), then switch back so t10 becomes a background-Tab terminal held by this device.
        const tabs = page.getByRole("region", { name: "Tab bar" });
        await tabs.getByRole("tab", { name: "后台" }).click();
        await expect(tabs.getByRole("tab", { name: "后台" })).toHaveAttribute(
          "aria-selected",
          "true",
        );
        await expect(page.locator('[data-slot="pane-card"]:visible')).toHaveCount(1);
        await expect
          .poll(async () => {
            const probe = (await probeBackground()).grid;
            return probe.join() === (await paneGrid(page, "c-d"))?.join();
          })
          .toBe(true);
        const initialBackground = (await probeBackground()).grid;
        await tabs.getByRole("tab", { name: "分屏" }).click();
        await expect(tabs.getByRole("tab", { name: "分屏" })).toHaveAttribute(
          "aria-selected",
          "true",
        );
        await expect(page.locator('[data-slot="pane-card"]:visible')).toHaveCount(3);
        await expect
          .poll(() => markersOnScreen(page, [...PANES.map(({ color }) => color), BACKGROUND_COLOR]))
          .toEqual([...PANES.map(({ address }) => expected[address]), undefined]);

        const readings: Record<string, Sampling> = {};

        // Drag the divider between left and right split Panes: DOM cards and canvas must move in the same frame at every step.
        let divider: Box | undefined;
        for (const handle of await page.getByRole("separator", { name: "Resize pane" }).all()) {
          const box = await handle.boundingBox();
          if (box && box.height > box.width && box.height > 50) divider = box;
        }
        if (!divider) throw new Error("找不到左右分屏的分隔线");
        const handle = { x: divider.x + divider.width / 2, y: divider.y + divider.height / 2 };
        const dragFrames = await sample(page, async () => {
          await page.mouse.move(handle.x, handle.y);
          await page.mouse.down();
          for (let step = 1; step <= 16; step++) {
            await page.mouse.move(handle.x - step * 12, handle.y);
            await page.waitForTimeout(32);
          }
          await page.mouse.up();
        });
        readings.drag = inspectFrames(dragFrames, "right");
        const accent = await page
          .getByRole("separator", { name: "Resize pane" })
          .first()
          .evaluate((element) => getComputedStyle(element, "::after").backgroundColor);
        const [ar = -1, ag = -1, ab = -1] = accent.match(/\d+/g)?.map(Number) ?? [];
        const dividerLine = inspectDividerLine(dragFrames, [ar, ag, ab]);
        // Design parity (SIGO-352): the canvas copy of the hovered accent line matches the DOM line it replaces pixel for pixel. Shoot the divider gap
        // (transparent on the canvas apart from the line) with the canvas line, then with the canvas hidden and the DOM line painted again.
        const gap = await page
          .getByRole("separator", { name: "Resize pane" })
          .evaluateAll((handles) => {
            const hovered = handles.find((handle) => handle.matches(":hover"));
            const rect = hovered?.getBoundingClientRect();
            return rect && { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
          });
        if (!gap) throw new Error("no hovered divider after the drag");
        const gapClip = {
          x: Math.round(gap.x),
          y: Math.round(gap.y + 40),
          width: Math.round(gap.width),
          height: Math.round(Math.min(200, gap.height - 80)),
        };
        const canvasLine = decodePng(
          await page.screenshot({
            clip: gapClip,
            path: join(evidence, `divider-line-${variant}-canvas.png`),
          }),
        );
        const showDomLine = (dom: boolean) =>
          page.evaluate((dom) => {
            const host = document.querySelector<HTMLElement>(".workspace-stage")!;
            const surface = host.querySelector<HTMLElement>("canvas[data-terminal-surface]")!;
            surface.style.visibility = dom ? "hidden" : "";
            if (dom) delete host.dataset.canvasChrome;
            else host.dataset.canvasChrome = "";
          }, dom);
        await showDomLine(true);
        const domLine = decodePng(
          await page.screenshot({
            clip: gapClip,
            path: join(evidence, `divider-line-${variant}-dom.png`),
          }),
        );
        await showDomLine(false);
        // Settle on the restored canvas before the next sampling (its first screencast frame repeats the last composited one).
        await expect
          .poll(async () =>
            (
              await markersOnScreen(
                page,
                PANES.map(({ color }) => color),
              )
            ).every(Boolean),
          )
          .toBe(true);
        let lineDiffer = 0;
        let lineInk = 0;
        for (let y = 0; y < domLine.height; y++)
          for (let x = 0; x < domLine.width; x++) {
            const [a, b] = [domLine.at(x, y), canvasLine.at(x, y)];
            if (close(a, [ar, ag, ab], 12)) lineInk += 1;
            if (a.some((value, index) => Math.abs(value - (b[index] ?? 0)) > 8)) lineDiffer += 1;
          }
        console.log(
          `SIGO-352 divider line canvas vs DOM (${variant})`,
          JSON.stringify({ clip: gapClip, lineInk, lineDiffer }),
        );
        expect(lineInk, "the DOM accent line shows in the divider gap").toBeGreaterThan(0);
        expect(lineDiffer, "canvas accent line pixels that differ from the DOM line").toBe(0);

        // Shrink the window.
        readings.resize = inspectFrames(
          await sample(page, async () => {
            for (let step = 1; step <= 10; step++) {
              await page.setViewportSize({ width: 1200 - step * 20, height: 800 - step * 12 });
              await page.waitForTimeout(40);
            }
          }),
          "right",
        );

        // After window resize, the background Tab's terminal PTY cols/rows also update without switching to it. Wait for a change settled for 1.5s (planned resize debounces 1s on geometry settle, SIGO-299)
        // before reading: waiting only for "any change" could catch transient values -- under heavy load a brief reconnect banner shrinks the main stage, or PTY momentarily reverts to core's default 200x120 during reconnect (SIGO-282 review C1).
        let seen = "";
        let since = 0;
        await expect
          .poll(
            async () => {
              const grid = (await probeBackground()).grid.join();
              if (grid !== seen) {
                seen = grid;
                since = Date.now();
              }
              return grid !== initialBackground.join() && Date.now() - since >= 1500;
            },
            { message: "后台标签终端的 PTY 行列应跟着窗口变并稳定下来", timeout: 15_000 },
          )
          .toBe(true);
        const backgroundAfter = (await probeBackground()).grid;

        // Split the focused Pane right (creates a new terminal). The new split nests inside the focused Pane's slot, so no existing grid origin moves,
        // and flat Pane rendering (SIGO-339) keeps every existing Pane mounted: each frame must still show all three markers at their settled spots.
        await page.getByRole("region", { name: "Terminal screen" }).first().click();
        // The Pane menu can cover probe markers and titles in the compositor frames.
        const apple = await page.evaluate(() => navigator.userAgent.includes("Macintosh"));
        const splitFrames = await sample(page, async () => {
          await page.keyboard.press(apple ? "Meta+d" : "Control+Shift+o");
          await expect(page.locator('[data-slot="pane-card"]:visible')).toHaveCount(4);
          await expect
            .poll(async () =>
              (
                await markersOnScreen(
                  page,
                  PANES.map(({ color }) => color),
                )
              ).every(Boolean),
            )
            .toBe(true);
        });
        readings.split = inspectFrames(splitFrames, "left");
        // Guard against a static capture: the new Pane's card must be absent from the first frame and drawn by the settled frame.
        const newCard = await newPaneBox(page);
        const splitChange = regionChange(splitFrames, newCard);

        // Switch to background Tab: canvas swaps scene to draw only it, with the grid already updated while in the background. Count intermediate switch frames: frames that are neither old scene
        // (3 markers, no background marker) nor new scene (only background marker).
        const switchFrames = await sample(page, async () => {
          await tabs.getByRole("tab", { name: "后台" }).click();
          await expect
            .poll(async () =>
              (await markersOnScreen(page, [PANES[0].color, BACKGROUND_COLOR])).map(Boolean),
            )
            .toEqual([false, true]);
        });
        const switching = intermediateFrames(switchFrames);
        expect(await paneGrid(page, "c-d")).toEqual(backgroundAfter);
        expect((await probeBackground()).grid).toEqual(backgroundAfter);

        const contexts = await gpuContexts();
        writeFileSync(
          join(evidence, `frames-${variant}.json`),
          JSON.stringify(
            {
              backend,
              initialBackground,
              backgroundAfter,
              readings,
              dividerLine,
              switching,
              contexts,
            },
            null,
            2,
          ),
        );
        console.log(`单画布切标签中间帧（${variant}）`, JSON.stringify(switching));
        console.log(`GPU 上下文（${variant}）`, JSON.stringify(contexts));
        // Perf lane: the frame-by-frame readings below (Tab switch, divider drag, resize, split) need a real GPU's frame pacing.
        if (perf) {
          // Tab switch has zero intermediate frames (SIGO-292 AC2): canvas and Tab tree swap scenes in the same task (SIGO-290 in-place presentation).
          expect(switching.intermediate, "切标签的中间帧").toEqual([]);
          expect(switching.target, "切标签后应采到新场景帧").toBeGreaterThan(0);
        }
        // Forced WebGL2: entire page (including render Worker) creates only one GL context, with no WebGPU context and no temporary probe contexts.
        if (backend === "webgl2") expect(contexts).toEqual(["webgl2"]);
        console.log(
          `SIGO-286 逐帧（${variant}）`,
          JSON.stringify(
            Object.fromEntries(
              Object.entries(readings).map(([key, { frames, positions, torn }]) => [
                key,
                { frames, positions, torn: torn.length },
              ]),
            ),
          ),
        );
        console.log(
          `SIGO-352 divider accent line per frame (${variant})`,
          JSON.stringify({ ...dividerLine, torn: dividerLine.torn.length }),
        );
        console.log(`SIGO-349 拆分新窗格区域变化（${variant}）`, JSON.stringify(splitChange));
        if (perf) {
          // The accent line is painted on the canvas next to the panes (SIGO-352): while dragging it moves on the same frame as the terminal content in every
          // sampled frame. With the line as DOM chrome above the canvas it trailed by a frame per step and covered the right Pane's content on that frame.
          expect(dividerLine.shown, "accent line frames sampled while dragging").toBeGreaterThan(5);
          expect(
            dividerLine.torn,
            "frames with the accent line off the canvas while dragging",
          ).toEqual([]);
          // Split (SIGO-349): existing markers never leave the canvas and never move, titles stay attached in every frame, and the capture spans the split.
          // Before SIGO-339 the split Pane remounted and its marker vanished for 2 frames; that blank was the only "movement" the old assertion saw.
          expect(readings.split.positions, "split 期间已有窗格的色标不应移动").toBe(1);
          expect(readings.split.torn, "split 期间每帧色标与标题都应在").toEqual([]);
          // The new card mostly shares the terminal background it replaces; its header and borders change ~5% of its box, a static capture changes none.
          expect(splitChange, "split 采样应覆盖拆分前后（新窗格区域应变化）").toBeGreaterThan(0.02);
          for (const [name, reading] of Object.entries(readings)) {
            if (name === "split") continue;
            // Drag and resize span multiple continuous positions.
            expect(reading.positions, `${name} 期间色标应移动`).toBeGreaterThan(2);
            // Same-frame sync (SIGO-303 AC1, SIGO-282 review B4): the DOM paints at least one frame after the canvas, so a DOM title trailed the terminal content by one
            // frame per step; with the title bar painted on the canvas next to its pane, no sampled frame may show the title offset from its pane.
            expect(reading.torn, `${name} 期间标题栏与窗格错位的帧`).toEqual([]);
          }
        }

        // Compare the first two rows and six columns of each split pane against an independent single-pane tab.
        // The same process supplies the probe marker. Matching cell sizes keep the pixel-class comparison valid.
        // Capture the split before replacing the reference layout; background tabs stop providing visible frames.
        await tabs.getByRole("tab", { name: "分屏" }).click();
        await expect
          .poll(async () =>
            (
              await markersOnScreen(
                page,
                PANES.map(({ color }) => color),
              )
            ).every(Boolean),
          )
          .toBe(true);
        const splits = [];
        for (const { address, name } of PANES) {
          const cell = await cellSize(page, address);
          const clip =
            cell &&
            (await cellBox(
              page,
              `.terminal-viewport[data-scene-address="${address}"]`,
              cell,
              6,
              2,
            ));
          const href = await page.getByRole("link", { name, exact: true }).getAttribute("href");
          if (!cell || !clip || !href) throw new Error(`Missing cells or a share link for ${name}`);
          const png = await page.screenshot({
            clip,
            path: join(evidence, `compare-${variant}-${name}-split.png`),
          });
          splits.push({ name, cell, href, png });
        }
        const { version } = (await layoutRpc(core.socketPath, "doc.get")).result;
        const referenceLayout = await layoutRpc(core.socketPath, "doc.set", {
          version,
          value: {
            spaces: [
              {
                id: "reference",
                name: "Reference",
                folder: "",
                tabs: PANES.map(({ address, id, name }) => ({ id, name, root: pane(id, address) })),
              },
            ],
          },
        });
        expect(referenceLayout.result).toEqual({ version: version + 1 });
        const comparisons: Record<string, unknown> = {};
        const reference = await page.context().newPage();
        try {
          for (const [index, { name, cell, href, png }] of splits.entries()) {
            await reference.goto(new URL(href, local.href).href);
            await expect(reference).toHaveURL(/space=reference/);
            const address = PANES[index]!.address;
            const alone = `.terminal-viewport[data-scene-address="${address}"]:visible`;
            await expect(reference.locator('[data-slot="pane-card"]:visible')).toHaveCount(1);
            await expect
              .poll(() =>
                reference
                  .locator(alone)
                  .locator("canvas[data-surface-pane]")
                  .evaluate(async (element) => {
                    const host = Reflect.get(window, "sigoTerminalScreen") as
                      | { screenText(element: Element): Promise<string | undefined> }
                      | undefined;
                    return host?.screenText(element);
                  }),
              )
              .toContain("KEYS[]");
            // The visible pane can paint the old PTY grid before attention resizes it to this tab.
            await expect
              .poll(() => cellSize(reference, address), { message: `${name} reference cell size` })
              .toEqual({
                width: expect.closeTo(cell.width, 0),
                height: expect.closeTo(cell.height, 0),
              });
            const clip = await cellBox(reference, alone, cell, 6, 2);
            if (!clip) throw new Error(`Could not measure the reference cells for ${name}`);
            const split = decodePng(png);
            // The reference pane may paint one frame later: poll until screenshots match.
            let reading: ReturnType<typeof inkMismatch> | undefined;
            await expect
              .poll(
                async () => {
                  const shot = await reference.screenshot({
                    clip,
                    path: join(evidence, `compare-${variant}-${name}-alone.png`),
                  });
                  reading = inkMismatch(split, decodePng(shot), markerColor(index));
                  return reading.ratio;
                },
                { message: `${name} split and reference panes should match` },
              )
              .toBeLessThan(0.02);
            comparisons[name] = reading;
          }
        } finally {
          await reference.close();
        }
        console.log(`SIGO-286 截图对照（${variant}）`, JSON.stringify(comparisons));
        writeFileSync(
          join(evidence, `compare-${variant}.json`),
          JSON.stringify(comparisons, null, 2),
        );
      } finally {
        await local?.dispose();
        try {
          await core?.stop();
        } finally {
          rmSync(root, { recursive: true, force: true });
        }
      }
    });
  }
