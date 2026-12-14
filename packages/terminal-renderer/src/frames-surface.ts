// Surface preparation and presentation for one renderer frame batch (frames.ts): pull screen rows, apply overlays,
// prepare pane glyph slots, draw native chrome, and submit each surface.
import type { WebRenderer, WebSurface } from "#wasm";

import type { RendererOverlay } from "./contract.ts";
import { bindSlot } from "./pool.ts";
import { pullScreen, screenChanged, screenText } from "./screen-source.ts";
import { fail, messageOf, panes, post } from "./state.ts";
import type { Pane, Surface } from "./state.ts";

const NONE = new Uint32Array(0);
const NONE_F32 = new Float32Array(0);

function applyOverlay(target: WebRenderer, overlay: RendererOverlay) {
  const { history, selection, link, scrollbar, preedit } = overlay;
  target.setOverlay(
    history?.rows ?? 0,
    history?.cols ?? 0,
    history?.cells ?? NONE,
    history?.text ?? "",
    selection
      ? Uint32Array.of(
          selection.startRow,
          selection.startCol,
          selection.endRow,
          selection.endCol,
          selection.rectangle ? 1 : 0,
        )
      : NONE,
    link ? Uint32Array.of(link.row, link.startCol, link.endCol) : NONE,
    scrollbar
      ? Float32Array.of(
          scrollbar.left,
          scrollbar.trackTop,
          scrollbar.trackHeight,
          scrollbar.thumbTop,
          scrollbar.thumbHeight,
          scrollbar.opacity,
          scrollbar.scrolled ? 1 : 0,
        )
      : NONE_F32,
    preedit?.cells ?? NONE,
    preedit?.text ?? "",
  );
  // Sub-row scroll and search matches (SIGO-192): one entry point each, reset/clear when absent.
  target.setScroll(overlay.scroll ?? 0);
  target.setKittyOffset(overlay.offset ?? 0);
  target.setMatches(overlay.matches?.spans ?? NONE, overlay.matches?.active ?? -1);
  // Predictive echo (SIGO-191): separate entry point, clear when absent.
  const prediction = overlay.prediction;
  target.setPrediction(
    prediction?.cells ?? NONE,
    prediction?.text ?? "",
    prediction?.cursor ? Uint32Array.of(prediction.cursor.col, prediction.cursor.row) : NONE,
  );
}

export interface Drawn {
  readonly pane: Pane;
  readonly seq: number;
  readonly screen: number;
  readonly frames: number;
  readonly applyMs: number;
  readonly renderMs: number;
}

/** Read changed rows from screen SAB, then apply queued overlays in arrival order (overlays match the grid dimensions at that moment). */
function pullContent(pane: Pane, target: WebRenderer, onMidUpdate: (pane: Pane) => void) {
  const screen = pane.screen;
  if (screen) {
    if (screenChanged(screen)) {
      const begin = performance.now();
      const placements = pullScreen(screen, target);
      if (placements) {
        pane.applied += 1;
        pane.applyMs += performance.now() - begin;
        screen.resume?.();
      } else {
        // Writer is mid-update: draw stale content this frame and re-read on the output clock (the next tick while streaming).
        onMidUpdate(pane);
      }
    } else {
      screen.resume?.();
    }
  }
  const overlay = pane.pendingOverlay;
  if (overlay) {
    pane.pendingOverlay = undefined;
    applyOverlay(target, overlay);
  }
}

/** Frame finished drawing: snapshot metrics needed for the receipt and reset accumulators. */
export function drawnItem(pane: Pane, renderMs: number): Drawn {
  const drawn = {
    pane,
    seq: pane.received,
    screen: pane.screen?.applied ?? -1,
    frames: pane.applied,
    applyMs: pane.applyMs,
    renderMs,
  };
  pane.applied = 0;
  pane.applyMs = 0;
  return drawn;
}

/** Reply to read-text requests: the grid matches what was just drawn (deferred until drawAll completes if content is pending). */
export function answerReads(pane: Pane): void {
  if (!pane.reads.length) return;
  // A pane off the stage is not drawn (its warm slot may be stale): read its text straight from the screen SAB.
  const drawn = pane.placed ? pane.renderer : undefined;
  const text = drawn?.text() ?? (pane.screen ? screenText(pane.screen) : "");
  for (const id of pane.reads.splice(0)) post({ kind: "text", pane: pane.id, id, text });
}

function paneNeedsPrepare(pane: Pane, renderer: WebRenderer, isDirty: boolean): boolean {
  return (
    !pane.prepared ||
    isDirty ||
    pane.pendingOverlay !== undefined ||
    (pane.screen !== undefined && screenChanged(pane.screen)) ||
    renderer.glyphsStale()
  );
}

export interface PreparedSurface {
  readonly surface: Surface;
  readonly target: WebSurface;
  readonly surfaceDirty: boolean;
  readonly begin: number;
  readonly placedIds: ReadonlySet<number>;
  readonly dirtySet: ReadonlySet<Pane>;
  readonly prepared: Pane[];
  readonly preparedSet: Set<Pane>;
  placedPrepared: boolean;
}

/**
 * Bind renderer slots for placed panes (pool.ts; a cold slot is filled from the screen SAB right here), then pull screen and prepare only
 * placed panes that have new content, are uninitialized, or have a stale atlas; panes off the stage are never prepared.
 */
export interface PreparedSurfacePanes {
  readonly prepared: Pane[];
  readonly preparedSet: Set<Pane>;
  readonly placedPrepared: boolean;
  readonly atlasReset: boolean;
}

export function prepareSurfacePanes(
  surface: Surface,
  target: WebSurface,
  dirtySet: ReadonlySet<Pane>,
  deferred: ReadonlySet<Pane>,
  onMidUpdate: (pane: Pane) => void,
): PreparedSurfacePanes {
  const prepared: Pane[] = [];
  const preparedSet = new Set<Pane>();
  let atlasReset = false;
  let placedPrepared = false;
  for (const placement of surface.placements) {
    const pane = panes.get(placement.pane);
    if (!pane || pane.failed || pane.surface !== surface.id || preparedSet.has(pane)) continue;
    try {
      const renderer = bindSlot(pane, target);
      if (deferred.has(pane) && pane.prepared) {
        // Streaming output waits for its tick: keep the last pulled content, only rebuild glyph slots a shared atlas reset invalidated.
        if (!renderer.glyphsStale()) continue;
        if (renderer.prepare()) atlasReset = true;
        placedPrepared = true;
        continue;
      }
      if (!paneNeedsPrepare(pane, renderer, dirtySet.has(pane))) continue;
      pullContent(pane, renderer, onMidUpdate);
      if (renderer.prepare()) atlasReset = true;
      pane.prepared = true;
      prepared.push(pane);
      preparedSet.add(pane);
      placedPrepared = true;
    } catch (error) {
      fail(pane, error);
    }
  }
  return { prepared, preparedSet, placedPrepared, atlasReset };
}

/** Re-prepare any placed or already-prepared panes whose glyph slots were invalidated by a shared atlas reset in the same batch. */
export function catchUpStaleSurfacePanes(entry: PreparedSurface): boolean {
  let atlasReset = false;
  for (const pane of panes.values()) {
    const renderer = pane.renderer;
    if (pane.surface !== entry.surface.id || !renderer || pane.failed) continue;
    const inLayout = entry.placedIds.has(pane.id);
    if (!inLayout) continue;
    try {
      if (!renderer.glyphsStale()) continue;
      if (renderer.prepare()) atlasReset = true;
      pane.prepared = true;
      if (!entry.preparedSet.has(pane)) {
        entry.preparedSet.add(pane);
        entry.prepared.push(pane);
      }
      entry.placedPrepared = true;
    } catch (error) {
      fail(pane, error);
    }
  }
  return atlasReset;
}

/** Queue this frame's title bars, divider accent lines, and drag dims on the surface target (defining icons it has not seen yet). */
function drawChrome(surface: Surface, target: WebSurface) {
  if (surface.clearChrome) {
    target.clearChrome();
    surface.clearChrome = false;
  }
  for (const draw of surface.chrome) {
    if (draw.kind === "rect") {
      const [tl, tr, br, bl] = draw.radius;
      target.chromeRect(
        draw.x,
        draw.y,
        draw.width,
        draw.height,
        tl,
        tr,
        br,
        bl,
        draw.fill,
        draw.stroke,
        draw.strokeWidth,
      );
    } else if (draw.kind === "text") {
      target.chromeText(
        draw.text,
        draw.size,
        draw.bold,
        draw.color,
        draw.x,
        draw.baseline,
        draw.clipLeft,
        draw.clipRight,
      );
    } else {
      const icon = surface.icons.get(draw.icon);
      if (!icon) continue;
      if (!surface.definedIcons.has(draw.icon)) {
        target.defineIcon(draw.icon, icon);
        surface.definedIcons.add(draw.icon);
      }
      target.chromeIcon(draw.icon, draw.x, draw.y, draw.size, draw.tint);
    }
  }
}

/** Record and submit the current layout of a single surface; returns false if WebGL2 context is stale (next frame scheduled), or marks surface and affected panes failed on error. */
export function presentSurface(
  surface: Surface,
  target: WebSurface,
  placedIds: ReadonlySet<number>,
  dirtySet: ReadonlySet<Pane>,
  onStale: (surface: Surface) => void,
): boolean {
  try {
    if (!target.begin()) {
      // WebGL2 canvas stale: redraw next frame.
      requestAnimationFrame(() => onStale(surface));
      return false;
    }
    for (const placement of surface.placements) {
      const pane = panes.get(placement.pane);
      const renderer = pane?.renderer;
      if (!pane || !renderer || pane.failed || pane.surface !== surface.id) continue;
      const { x, y, width, height, originX, originY, radius, scale } = placement;
      target.drawPane(
        renderer,
        x,
        y,
        width,
        height,
        originX,
        originY,
        radius?.tl ?? 0,
        radius?.tr ?? 0,
        radius?.br ?? 0,
        radius?.bl ?? 0,
        scale?.x ?? 1,
        scale?.y ?? 1,
        pane.screen?.alternateScreen ?? false,
      );
    }
    // Native pane chrome (SIGO-529): in the same pass as the panes, so title bars and divider lines move on the same frame.
    drawChrome(surface, target);
    target.finish();
    surface.presentedSeq = surface.seq;
    return true;
  } catch (error) {
    surface.failed = true;
    for (const pane of panes.values()) {
      if (pane.surface !== surface.id || pane.failed) continue;
      if (placedIds.has(pane.id) || dirtySet.has(pane)) fail(pane, error);
    }
    console.error(`单画布绘制失败：${messageOf(error)}`);
    return false;
  }
}

/**
 * Present and settle a prepared surface (SIGO-286 / SIGO-296 / SIGO-324 / SIGO-462): all surfaces in the batch prepare first
 * so cross-surface WebGPU atlas resets catch up before any `RenderPass` records glyph slot coordinates.
 */
export function finishSurface(
  entry: PreparedSurface,
  drawn: Drawn[],
  presentations: Drawn[] | undefined,
  onStale: (surface: Surface) => void,
): Drawn[] | undefined {
  const { surface, target, surfaceDirty, begin, placedIds, dirtySet, prepared, placedPrepared } =
    entry;
  const needPresent = surfaceDirty || surface.presentedSeq < surface.seq || placedPrepared;
  if (needPresent && !presentSurface(surface, target, placedIds, dirtySet, onStale))
    return presentations;

  const renderMs = performance.now() - begin;
  const settled = new Set<Pane>(prepared);
  if (surfaceDirty) {
    for (const placement of surface.placements) {
      const pane = panes.get(placement.pane);
      if (
        pane &&
        (pane.report || pane.presentation) &&
        pane.renderer &&
        !pane.failed &&
        pane.surface === surface.id
      )
        settled.add(pane);
    }
  }
  for (const pane of settled) {
    if (!pane.renderer || pane.failed) continue;
    const item = drawnItem(pane, renderMs);
    drawn.push(item);
    if (pane.presentation && needPresent && placedIds.has(pane.id))
      (presentations ??= []).push(item);
  }
  if (needPresent)
    post({ kind: "presented", surface: surface.id, seq: surface.seq, drawMs: renderMs });
  return presentations;
}
