// Renderer module frame pacing: interactive overlays queue on each pane, and new screen SAB frames only set a dirty flag;
// both are read and drawn in the next draw batch. Panes with new content in the same batch draw and submit together, then report timings once GPU work finishes.
import type { WebDevice, WebRenderer, WebSurface } from "#wasm";

import type { RendererOverlay } from "./contract.ts";
import { resolvedSharedDevice, sharedDevice } from "./device.ts";
import { OutputClock } from "./output-clock.ts";
import { bindSlot, trimSlots } from "./pool.ts";
import { pullScreen, screenChanged, screenText } from "./screen-source.ts";
import { fail, messageOf, panes, post, surfaces } from "./state.ts";
import type { Pane, Surface } from "./state.ts";

/**
 * When elapsed time since the last draw exceeds this threshold (one 120Hz frame), a redraw (overlay, layout, blink) draws immediately (next macrotask to coalesce messages in the same batch) without waiting for rAF:
 * waiting for rAF when content arrives mid-frame adds nearly a full extra frame of latency. Back-to-back redraws below this threshold fall back to rAF coalescing (at most one draw per frame).
 * Interactive output never waits for rAF alone: sustained output is already paced by the output tick. While other panes stream it
 * races the next macrotask against the next animation frame instead (see {@link schedule}).
 */
const IMMEDIATE_AFTER_MS = 1000 / 120;

const NONE = new Uint32Array(0);
const NONE_F32 = new Float32Array(0);

/** Pending immediate batch: on the next macrotask, or on the next animation frame. */
let scheduled: "task" | "frame" | undefined;
/** An animation frame is already requested to race the pending interactive batch against its macrotask. */
let racing = false;
/** Start of the last draw batch of any kind (rAF coalescing of redraws). */
let lastDraw = Number.NEGATIVE_INFINITY;
/** Start of the last batch the output tick is phased from: tick batches, and immediate batches while no tick is pending. */
let lastTick = Number.NEGATIVE_INFINITY;
/** Shared output tick (ADR-0049 decision 6): pending timer and when it fires. */
let tick: { timer: ReturnType<typeof setTimeout>; due: number } | undefined;
const clock = new OutputClock();
/**
 * Panes dirty only with streaming output that waits for the tick (SIGO-528). Immediate batches (interactive output, redraws) leave them
 * dirty and draw them with their last prepared content, so a neighbor flood is never pulled or prepared off its tick.
 */
const streaming = new WeakSet<Pane>();
/** Whether an async GPU error watch for non-report frames is already in flight (deduplicated to avoid stacking onSubmittedWorkDone every frame). */
let errorWatchInFlight = false;
/** Another non-report frame was submitted while a watch was in flight: run a follow-up check after gpuIdle() completes so tail-frame async errors are not missed. */
let errorWatchPending = false;

export function nextFrame(callback: () => void): void {
  requestAnimationFrame(callback);
}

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

interface Drawn {
  readonly pane: Pane;
  readonly seq: number;
  readonly screen: number;
  readonly frames: number;
  readonly applyMs: number;
  readonly renderMs: number;
}

/** Read changed rows from screen SAB, then apply queued overlays in arrival order (overlays match the grid dimensions at that moment). */
function pullContent(pane: Pane, target: WebRenderer) {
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
        markOutput(pane);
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
function drawnItem(pane: Pane, renderMs: number): Drawn {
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

interface PreparedSurface {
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
function prepareSurfacePanes(
  surface: Surface,
  target: WebSurface,
  dirtySet: ReadonlySet<Pane>,
  deferred: ReadonlySet<Pane>,
) {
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
      pullContent(pane, renderer);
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
function catchUpStaleSurfacePanes(entry: PreparedSurface): boolean {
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
function presentSurface(
  surface: Surface,
  target: WebSurface,
  placedIds: ReadonlySet<number>,
  dirtySet: ReadonlySet<Pane>,
): boolean {
  try {
    if (!target.begin()) {
      // WebGL2 canvas stale: redraw next frame.
      nextFrame(() => markSurfaceDirty(surface));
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
function finishSurface(
  entry: PreparedSurface,
  drawn: Drawn[],
  presentations: Drawn[] | undefined,
): Drawn[] | undefined {
  const { surface, target, surfaceDirty, begin, placedIds, dirtySet, prepared, placedPrepared } =
    entry;
  const needPresent = surfaceDirty || surface.presentedSeq < surface.seq || placedPrepared;
  if (needPresent && !presentSurface(surface, target, placedIds, dirtySet)) return presentations;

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

/**
 * One draw batch: prepare all dirty surfaces (catching up cross-surface shared atlas resets), present them together, then settle errors and timings.
 * A tick batch (`onTick`) draws every dirty pane; an immediate batch leaves panes that only stream to the pending tick and keeps its phase.
 */
function drawAll(onTick: boolean) {
  const begin = performance.now();
  lastDraw = begin;
  if (onTick) {
    if (tick) clearTimeout(tick.timer);
    tick = undefined;
  }
  if (!tick) lastTick = begin;
  const drawn: Drawn[] = [];
  let presentations: Drawn[] | undefined;
  const onSurfaces = new Map<number, Pane[]>();
  const answered: Pane[] = [];
  const deferred = new Set<Pane>();
  for (const pane of panes.values()) {
    if (onTick) streaming.delete(pane);
    if (!pane.dirty || !pane.placed) continue;
    if (streaming.has(pane)) {
      deferred.add(pane);
      continue;
    }
    pane.dirty = false;
    const list = onSurfaces.get(pane.surface) ?? [];
    list.push(pane);
    onSurfaces.set(pane.surface, list);
    answered.push(pane);
  }
  const entries: PreparedSurface[] = [];
  let anyAtlasReset = false;
  for (const surface of surfaces.values()) {
    const dirtyPanes = onSurfaces.get(surface.id) ?? [];
    if (!surface.dirty && !dirtyPanes.length && surface.presentedSeq >= surface.seq) continue;
    const surfaceDirty = surface.dirty;
    surface.dirty = false;
    const target = surface.target;
    if (!target || surface.failed) continue;
    const surfaceBegin = performance.now();
    const placedIds = new Set(surface.placements.map((placement) => placement.pane));
    const dirtySet = new Set(dirtyPanes);
    const { prepared, preparedSet, placedPrepared, atlasReset } = prepareSurfacePanes(
      surface,
      target,
      dirtySet,
      deferred,
    );
    if (atlasReset) anyAtlasReset = true;
    entries.push({
      surface,
      target,
      surfaceDirty,
      begin: surfaceBegin,
      placedIds,
      dirtySet,
      prepared,
      preparedSet,
      placedPrepared,
    });
  }
  // If any pane on any surface filled and reset a shared atlas during preparation, catch up all affected surfaces before recording passes.
  for (let pass = 0; pass < 2 && anyAtlasReset; pass += 1) {
    anyAtlasReset = false;
    for (const entry of entries) {
      if (catchUpStaleSurfacePanes(entry)) anyAtlasReset = true;
    }
  }
  const device = resolvedSharedDevice();
  device?.beginBatch();
  try {
    for (const entry of entries) {
      presentations = finishSurface(entry, drawn, presentations);
    }
  } finally {
    device?.endBatch();
  }
  if (presentations)
    for (const item of presentations) {
      const target = item.pane.renderer;
      if (target) item.pane.presentation?.(item.screen, () => target.text());
    }
  for (const pane of answered) answerReads(pane);
  // Slots beyond the pool size belonged to a scene with more than 12 panes that just left the stage.
  trimSlots();
  if (!drawn.length) return;
  if (drawn.some((item) => item.pane.report)) void settleBatch(drawn, begin);
  else checkNoReportErrors(drawn);
}

function isWebgl2Pane(pane: Pane): boolean {
  return surfaces.get(pane.surface)?.backend === "webgl2";
}

function paneSyncError(pane: Pane, deviceError: string | undefined): string | undefined {
  if (isWebgl2Pane(pane)) return pane.renderer?.takeError();
  return deviceError ?? pane.renderer?.takeError();
}

function watchSharedDeviceError(shared: WebDevice) {
  errorWatchInFlight = true;
  void shared
    .gpuIdle()
    .then(
      () => shared.takeError(),
      (error: unknown) => messageOf(error),
    )
    .then((error) => {
      errorWatchInFlight = false;
      if (error) {
        errorWatchPending = false;
        for (const pane of panes.values())
          if (!pane.failed && !isWebgl2Pane(pane)) fail(pane, new Error(`GPU 报错：${error}`));
        return;
      }
      if (!errorWatchPending) return;
      errorWatchPending = false;
      for (const pane of panes.values()) {
        if (!pane.failed && !isWebgl2Pane(pane)) return watchSharedDeviceError(shared);
      }
    });
}

/** Lightweight error check for panes without report: check all panes synchronously, maintain a single deduplicated async WebGPU watch with tail-frame catch-up. */
function checkNoReportErrors(drawn: readonly Drawn[]) {
  const shared = resolvedSharedDevice();
  const deviceError = shared?.takeError();
  let hasWebgpuPane = false;
  for (const { pane } of drawn) {
    if (!panes.has(pane.id)) continue;
    if (!isWebgl2Pane(pane)) hasWebgpuPane = true;
    const error = paneSyncError(pane, deviceError);
    if (error) fail(pane, new Error(`GPU 报错：${error}`));
  }
  if (!shared || !hasWebgpuPane) return;
  if (errorWatchInFlight) {
    errorWatchPending = true;
    return;
  }
  watchSharedDeviceError(shared);
}

/** Single surface layout changed: redraw the entire surface. */
export function markSurfaceDirty(surface: Surface): void {
  surface.dirty = true;
  schedule(false);
}

/** Draw a batch immediately (single surface received new layout: reflow in the same frame as DOM without waiting for rAF). */
export function drawNow(): void {
  drawAll(false);
}

async function settleBatch(drawn: readonly Drawn[], begin: number) {
  const shared = await sharedDevice()?.catch(() => undefined);
  // WebGPU panes share one device so one wait suffices; WebGL2 panes wait on their own surface's GL device (submission is synchronous, wait resolves immediately).
  // If the device is lost mid-flight, waiting rejects: fail those panes as GPU errors instead of leaving a receipt pending forever.
  let lost: string | undefined;
  try {
    const waits: Promise<unknown>[] = [];
    if (shared && drawn.some(({ pane }) => !isWebgl2Pane(pane))) waits.push(shared.gpuIdle());
    for (const { pane } of drawn)
      if (!shared || isWebgl2Pane(pane)) waits.push(pane.renderer?.gpuIdle() ?? Promise.resolve());
    await Promise.all(waits);
  } catch (error) {
    lost = messageOf(error);
  }
  const gpuMs = performance.now() - begin;
  const deviceError = lost ?? shared?.takeError();
  for (const item of drawn) {
    const { pane } = item;
    if (!panes.has(pane.id)) continue;
    const error = paneSyncError(pane, deviceError);
    if (error) {
      fail(pane, new Error(`GPU 报错：${error}`));
      continue;
    }
    if (!pane.report) continue;
    post({
      kind: "rendered",
      pane: pane.id,
      seq: item.seq,
      screen: item.screen,
      frames: item.frames,
      applyMs: item.applyMs,
      renderMs: item.renderMs,
      gpuMs,
    });
  }
}

function runScheduled() {
  // A frame callback superseded by an earlier macrotask batch finds nothing scheduled.
  if (!scheduled) return;
  scheduled = undefined;
  drawAll(false);
}

function runRaced() {
  racing = false;
  runScheduled();
}

/**
 * Schedule an immediate batch: interactive output on the next macrotask (or, while other panes stream, the next animation frame if
 * that runs first); redraws on the next macrotask too unless one just drew (then on rAF). While panes stream, the main thread runs
 * the pending frame (their view work and tick draw) before a queued macrotask, so an echo drawn from the macrotask missed that frame
 * and presented a vsync later (SIGO-524 regression follow-up); drawn inside the frame, it presents with it. With no streaming tick
 * pending the macrotask runs first anyway, so no frame is requested.
 */
function schedule(interactive: boolean) {
  if (interactive && tick && !racing) {
    racing = true;
    nextFrame(runRaced);
  }
  if (scheduled === "task") return;
  if (interactive || performance.now() - lastDraw >= IMMEDIATE_AFTER_MS) {
    scheduled = "task";
    setTimeout(runScheduled, 0);
  } else if (!scheduled) {
    scheduled = "frame";
    nextFrame(runScheduled);
  }
}

/** Pane has new content: schedule in the next draw batch. Panes off the stage only remember it (no wakeup). */
export function markDirty(pane: Pane): void {
  streaming.delete(pane);
  pane.dirty = true;
  if (pane.placed) schedule(false);
}

/**
 * The tick asks for its animation frame this long before it is due, so it draws on the first vsync near the due time (about half a
 * 60 Hz frame early, so on average it lands on time). Drawing streaming output at the start of a frame keeps it off the frame an interactive echo
 * presents on (SIGO-528): a tick on a bare timer could submit mid-frame right before an echo and push the echo a vsync later.
 */
export const TICK_FRAME_LEAD_MS = 8;

function runTick(owner: NonNullable<typeof tick>) {
  // A frame requested by a tick that was since replaced or already drawn.
  if (tick !== owner) return;
  tick = undefined;
  drawAll(true);
}

/** Run the next draw batch on the shared output tick, `delay` ms after the last tick-phased draw (coalesces every streaming pane). */
function scheduleTick(delay: number) {
  const due = Math.max(performance.now(), lastTick + delay);
  if (tick && tick.due <= due) return;
  if (tick) clearTimeout(tick.timer);
  const next: NonNullable<typeof tick> = {
    timer: setTimeout(
      () => nextFrame(() => runTick(next)),
      Math.max(0, due - TICK_FRAME_LEAD_MS - performance.now()),
    ),
    due,
  };
  tick = next;
}

/**
 * New screen output on a placed pane (ADR-0049 decision 6): output right after local input on this pane, or the first output after
 * quiet, draws immediately; sustained output waits for the shared 16 ms tick (32 ms under concurrent streams or a flood).
 */
export function markOutput(pane: Pane): void {
  // Already waiting for an immediate batch (overlay, interactive output): streaming output joins it.
  const urgent = pane.dirty && !streaming.has(pane);
  pane.dirty = true;
  if (!pane.placed) return;
  const delay = clock.output(pane.id, performance.now(), pane.screen?.rows.bytes ?? 0);
  if (delay === 0) {
    streaming.delete(pane);
    schedule(true);
    return;
  }
  if (!urgent) streaming.add(pane);
  scheduleTick(delay);
}

/** Local input was sent from this pane: its output in the next 200 ms passes straight through. */
export function noteInput(pane: Pane): void {
  clock.input(pane.id, performance.now());
}

/** Pane closed: it no longer counts as an output stream. */
export function forgetOutput(pane: Pane): void {
  clock.forget(pane.id);
  streaming.delete(pane);
}
