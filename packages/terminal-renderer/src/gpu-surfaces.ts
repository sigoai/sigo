// Single-surface lifecycle (ADR-0028, SIGO-286): create surface, swap canvas / resize, receive layout, close surface.
// Frame rendering is handled by drawSurface in frames.ts. Layout (which panes to draw and where) is provided wholesale and drawn immediately on receipt
// without waiting for rAF, so panes reflow in the same frame as DOM titlebars.
import type { WebSurface } from "#wasm";

import type { RendererBackend, SurfaceImagePlacement, SurfacePlacement } from "./contract.ts";
import { createSurface, resolvedSharedDevice } from "./device.ts";
import { drawNow, markSurfaceDirty } from "./frames.ts";
import { trimSlots } from "./pool.ts";
import { messageOf, panes, surfaces } from "./state.ts";
import type { Pane, Surface } from "./state.ts";

const ready = new Map<number, Promise<WebSurface | undefined>>();

let placementListener: (pane: Pane) => void = () => {};

/** Called for every pane whose placed state changes (core.ts starts or stops its watcher and cursor blink). */
export function setPlacementListener(listener: (pane: Pane) => void): void {
  placementListener = listener;
}

/** Replace the surface's placements and update each affected pane's placed state. */
function place(surface: Surface, placements: readonly SurfacePlacement[]) {
  const previous = surface.placements;
  surface.placements = placements;
  const next = new Set(placements.map((placement) => placement.pane));
  for (const { pane: id } of previous) {
    const pane = panes.get(id);
    if (!pane || !pane.placed || next.has(id)) continue;
    pane.placed = false;
    placementListener(pane);
  }
  for (const id of next) {
    const pane = panes.get(id);
    if (!pane || pane.placed || pane.surface !== surface.id) continue;
    pane.placed = true;
    placementListener(pane);
  }
}

/** Resolves when this surface is created (or undefined if creation fails, in which case panes treat the renderer as unavailable). */
export function surfaceReady(id: number): Promise<WebSurface | undefined> {
  return ready.get(id) ?? Promise.resolve(undefined);
}

function settle(surface: Surface, target: WebSurface): WebSurface | undefined {
  if (surfaces.get(surface.id) !== surface) {
    target.free();
    return undefined;
  }
  surface.target = target;
  try {
    if (surface.pendingCanvas) target.setCanvas(surface.pendingCanvas);
    if (surface.pendingSize) target.resize(surface.pendingSize.width, surface.pendingSize.height);
  } catch (error) {
    console.error(`单画布换画布失败：${messageOf(error)}`);
    surface.failed = true;
  }
  surface.pendingCanvas = undefined;
  surface.pendingSize = undefined;
  for (const [image, { canvas, width, height }] of surface.pendingImages)
    copyImage(surface, target, image, canvas, width, height);
  surface.pendingImages.clear();
  if (!surface.parked) markSurfaceDirty(surface);
  return target;
}

export function openSurface(id: number, canvas: HTMLCanvasElement, backend: RendererBackend): void {
  if (surfaces.has(id)) return;
  const surface: Surface = {
    id,
    backend,
    target: undefined,
    pendingCanvas: undefined,
    pendingSize: undefined,
    placements: [],
    images: [],
    pendingImages: new Map(),
    seq: 0,
    presentedSeq: 0,
    dirty: false,
    parked: false,
    failed: false,
  };
  surfaces.set(id, surface);
  if (backend === "webgpu") {
    const device = resolvedSharedDevice();
    if (device) {
      try {
        const settled = settle(surface, device.surface(canvas));
        ready.set(id, Promise.resolve(settled));
      } catch (error) {
        console.warn(`Surface unavailable: ${messageOf(error)}`);
        surface.failed = true;
        ready.set(id, Promise.resolve(undefined));
      }
      return;
    }
  }
  ready.set(
    id,
    createSurface(canvas, backend).then(
      (target) => settle(surface, target),
      (error: unknown) => {
        console.warn(`单画布不可用：${messageOf(error)}`);
        surface.failed = true;
        return undefined;
      },
    ),
  );
}

/** Swap canvas (WebGPU): when pixel dimensions change, the main thread creates a canvas at the new size and passes it here. */
export function swapSurfaceCanvas(id: number, canvas: HTMLCanvasElement): void {
  const surface = surfaces.get(id);
  if (!surface) return;
  if (!surface.target) {
    surface.pendingCanvas = canvas;
    return;
  }
  try {
    surface.target.setCanvas(canvas);
  } catch (error) {
    console.error(`单画布换画布失败：${messageOf(error)}`);
    surface.failed = true;
  }
  markSurfaceDirty(surface);
}

/** Resize canvas pixel dimensions (WebGL2). */
export function resizeSurface(
  id: number,
  width: number,
  height: number,
  canvas?: HTMLCanvasElement,
): void {
  const surface = surfaces.get(id);
  if (!surface) return;
  if (!surface.target) {
    if (canvas) {
      canvas.width = width;
      canvas.height = height;
    }
    surface.pendingSize = { width, height };
    return;
  }
  try {
    surface.target.resize(width, height);
  } catch (error) {
    console.error(`单画布改尺寸失败：${messageOf(error)}`);
    surface.failed = true;
  }
  markSurfaceDirty(surface);
}

function copyImage(
  surface: Surface,
  target: WebSurface,
  image: number,
  canvas: HTMLCanvasElement,
  width: number,
  height: number,
) {
  try {
    target.setImage(image, canvas, width, height);
  } catch (error) {
    console.error(`单画布标题栏图像上传失败：${messageOf(error)}`);
    surface.failed = true;
  }
}

/** Chrome image content (SIGO-303): copy now, or keep the latest source until the surface is ready. Drawn by the next layout. */
export function setSurfaceImage(
  id: number,
  image: number,
  canvas: HTMLCanvasElement,
  width: number,
  height: number,
): void {
  const surface = surfaces.get(id);
  if (!surface) return;
  if (!surface.target) {
    surface.pendingImages.set(image, { canvas, width, height });
    return;
  }
  copyImage(surface, surface.target, image, canvas, width, height);
}

export function dropSurfaceImage(id: number, image: number): void {
  const surface = surfaces.get(id);
  if (!surface) return;
  surface.pendingImages.delete(image);
  surface.target?.dropImage(image);
}

/** Park a hidden surface onto a 1x1 target without scheduling a draw pass, preserving WebSurface and all pane renderers (SIGO-462). */
export function parkSurface(id: number, parkCanvas?: HTMLCanvasElement): void {
  const surface = surfaces.get(id);
  if (!surface) return;
  surface.parked = true;
  place(surface, []);
  trimSlots();
  surface.images = [];
  surface.pendingImages.clear();
  surface.dirty = false;
  surface.presentedSeq = surface.seq;
  if (surface.backend === "webgpu" && parkCanvas) {
    if (!surface.target) {
      surface.pendingCanvas = parkCanvas;
      return;
    }
    try {
      surface.target.setCanvas(parkCanvas);
    } catch (error) {
      console.error(`Failed to park WebGPU surface canvas: ${messageOf(error)}`);
      surface.failed = true;
    }
    return;
  }
  if (surface.backend === "webgl2") {
    if (!surface.target) {
      if (parkCanvas) {
        parkCanvas.width = 1;
        parkCanvas.height = 1;
      }
      surface.pendingSize = { width: 1, height: 1 };
      return;
    }
    try {
      surface.target.resize(1, 1);
    } catch (error) {
      console.error(`Failed to park WebGL2 surface size: ${messageOf(error)}`);
      surface.failed = true;
    }
  }
}

/** Panes, title bars, and positions for this frame: replace wholesale and draw immediately. */
export function layoutSurface(
  id: number,
  seq: number,
  placements: readonly SurfacePlacement[],
  images: readonly SurfaceImagePlacement[],
): void {
  const surface = surfaces.get(id);
  if (!surface) return;
  surface.parked = false;
  place(surface, placements);
  surface.images = images;
  surface.seq = Math.max(surface.seq, seq);
  surface.dirty = true;
  drawNow();
}

export function closeSurface(id: number): void {
  const surface = surfaces.get(id);
  if (!surface) return;
  place(surface, []);
  surfaces.delete(id);
  ready.delete(id);
  surface.target?.free();
  surface.target = undefined;
}
