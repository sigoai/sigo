import type { KittyImagePixels } from "@sigo/terminal-vt/engine";

// Renderer module entry (ADR-0018): one renderer module and one GPU device per page, drawing all panes (SIGO-187).
// New screen SAB frames (ADR-0028) are read and rendered in the next draw batch; panes with new content in the same batch draw and submit together.
// Falls back to WebGL2 when WebGPU is unavailable. All main-area panes draw on the same single surface (SIGO-286), see gpu-surfaces.ts.
// Runs on the main thread (ADR-0028: main-thread commit, presented in the same frame as DOM): the host calls the `renderer` methods directly and receives events via setOutlet.
//
// This file exposes the module methods and handles pane lifecycle; see device.ts for backend selection, frames.ts for frame pacing and drawing,
// and font-registry.ts for font registration.
import type { WebRenderer } from "#wasm";

import type { RendererCore } from "./client-types.ts";
import type { RendererLook } from "./contract.ts";
import { chooseBackend } from "./device.ts";
import { registerLocalFonts, storeLocalFonts } from "./font-registry.ts";
import {
  answerReads,
  forgetOutput,
  markDirty,
  markOutput,
  nextFrame,
  noteInput,
} from "./frames.ts";
import {
  closeSurface,
  dropSurfaceImage,
  layoutSurface,
  openSurface,
  parkSurface,
  resizeSurface,
  setPlacementListener,
  setSurfaceImage,
  surfaceReady,
  swapSurfaceCanvas,
} from "./gpu-surfaces.ts";
import { poolStats, releaseSlot, setSlotHooks } from "./pool.ts";
import { openScreen, watchScreen } from "./screen-source.ts";
import { fail, messageOf, panes, post, setOutlet, surfaces } from "./state.ts";
import type { Pane } from "./state.ts";

const CURSOR_CODES = { block: 0, bar: 1, underline: 2 } as const;

/** Half-period of cursor blink (matches CanvasRenderer's 530ms). */
const BLINK_INTERVAL_MS = 530;

/** Source of cursor blink ticks: invokes `tick` every `ms` milliseconds and returns a stop function. */
export interface BlinkTimers {
  start(tick: () => void, ms: number): () => void;
}

const REAL_BLINK_TIMERS: BlinkTimers = {
  start(tick, ms) {
    const timer = setInterval(tick, ms);
    return () => clearInterval(timer);
  },
};

let blinkTimers: BlinkTimers = REAL_BLINK_TIMERS;

/**
 * Swap the blink timer source (tests use manually driven fake timers to make on/off transitions deterministic);
 * pass undefined to restore real timers. Affects only panes that start blinking afterward.
 */
export function setBlinkTimers(timers: BlinkTimers | undefined): void {
  blinkTimers = timers ?? REAL_BLINK_TIMERS;
}

/** Cursor blink: toggle only the cursor instance's on/off phase and draw a frame (cells are not rebuilt). Steady on when not blinking or off the stage. */
function syncBlink(pane: Pane) {
  const enabled = (pane.look?.cursorBlink ?? false) && pane.placed;
  if (enabled === (pane.stopBlink !== undefined)) return;
  pane.stopBlink?.();
  pane.stopBlink = undefined;
  pane.blinkOn = true;
  pane.renderer?.setCursorBlink(true);
  if (!enabled) return;
  pane.stopBlink = blinkTimers.start(() => {
    if (!pane.renderer) return;
    pane.blinkOn = !pane.blinkOn;
    pane.renderer.setCursorBlink(pane.blinkOn);
    markDirty(pane);
  }, BLINK_INTERVAL_MS);
}

/** Arm the screen watcher only while the pane is placed with a renderer slot; otherwise let any wait lapse silently. */
function syncWatch(pane: Pane) {
  const screen = pane.screen;
  if (!screen) return;
  const watching = pane.placed && pane.renderer !== undefined && !pane.failed;
  if (screen.watching === watching) return;
  screen.watching = watching;
  if (watching) screen.resume?.();
}

/** Placement changed (layout, park, close): start or stop the per-pane timers and watchers that only visible panes need. */
function placementChanged(pane: Pane): void {
  syncBlink(pane);
  syncWatch(pane);
}

/** Look last applied to each slot (a reused slot only re-registers local fonts when the family changes). */
const slotFamilies = new WeakMap<WebRenderer, string>();

function lookOnSlot(target: WebRenderer, next: RendererLook) {
  const previous = slotFamilies.get(target);
  // Switched to a newly created shared atlas on the single surface (SIGO-286): register local fonts on it too.
  const fresh = target.setMetrics(
    next.cellWidth,
    next.cellHeight,
    next.baseline,
    next.dpr,
    next.fontSize,
    next.fontFamily,
  );
  target.setTheme(next.foreground, next.background, next.cursor, Uint32Array.from(next.palette));
  target.setCursor(CURSOR_CODES[next.cursorStyle], next.focused);
  target.setSelectionColors(next.selectionBackground, next.selectionForeground);
  if (previous !== next.fontFamily || fresh) registerLocalFonts(target, next.fontFamily);
  slotFamilies.set(target, next.fontFamily);
}

setPlacementListener(placementChanged);

setSlotHooks({
  fill(pane, target) {
    if (pane.look) lookOnSlot(target, pane.look);
    target.setCursorBlink(pane.blinkOn);
    for (const image of pane.kittyImages.values()) putKittyImage(target, image);
    pane.pendingOverlay ??= pane.overlay;
    // Armed by the pull in this same draw batch (`screen.resume`), so binding schedules no extra draw.
    if (pane.screen) pane.screen.watching = pane.placed && !pane.failed;
  },
  released(pane) {
    syncWatch(pane);
  },
});

/** Report the pane ready once its surface is: the renderer slot itself is bound later, when a layout places the pane. */
function opened(pane: Pane) {
  if (!panes.has(pane.id) || pane.opened) return;
  pane.opened = true;
  post({ kind: "ready", pane: pane.id });
  markDirty(pane);
}

function open(pane: Pane) {
  if (surfaces.get(pane.surface)?.target) {
    opened(pane);
    return;
  }
  void surfaceReady(pane.surface).then((surface) => {
    if (surface) opened(pane);
    else if (panes.has(pane.id))
      post({ kind: "unavailable", pane: pane.id, reason: "单画布不可用" });
  });
}

function putKittyImage(target: WebRenderer, image: KittyImagePixels) {
  target.setKittyImage(
    image.image,
    image.generation,
    image.frame,
    image.width,
    image.height,
    image.rgba,
  );
}

/** Attach (or detach) a screen SAB: stop the old wait loop and read the new one from the full screen. */
function attachScreen(pane: Pane, buffer: SharedArrayBuffer | null) {
  if (pane.screen) pane.screen.stopped = true;
  pane.screen = undefined;
  // Kitty pixels belong to the previous SAB's frames; the parser worker resends them for the new one (SIGO-304).
  pane.kittyImages.clear();
  pane.renderer?.clearKitty();
  if (!buffer) return;
  try {
    const screen = openScreen(buffer);
    pane.screen = screen;
    watchScreen(
      screen,
      () => {
        if (panes.get(pane.id) === pane) markOutput(pane);
      },
      nextFrame,
    );
    syncWatch(pane);
  } catch (error) {
    fail(pane, error);
  }
}

function close(pane: Pane) {
  attachScreen(pane, null);
  panes.delete(pane.id);
  pane.placed = false;
  syncBlink(pane);
  forgetOutput(pane);
  pane.pendingOverlay = undefined;
  // Release this pane's slot (instance buffers, etc.); shared device, surface, and atlas remain for other panes.
  releaseSlot(pane);
}

function newPane(id: number, report: boolean, surface: number): Pane {
  return {
    id,
    report,
    renderer: undefined,
    placed: false,
    opened: false,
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
    surface,
    kittyImages: new Map(),
  };
}

/** Look up a live pane and count one more update for it (text reads are not counted). */
function updated(id: number): Pane | undefined {
  const pane = panes.get(id);
  if (pane) pane.received += 1;
  return pane;
}

/** The renderer module, called directly by the host (client.ts) on the main thread. */
export const renderer: RendererCore = {
  setOutlet,
  init(host, preference) {
    // Choose backend upfront: the host waits for backend selection before creating the single surface (WebGPU swaps canvas, WebGL2 resizes).
    chooseBackend(preference).then(
      (backend) => post({ kind: "backend", host, backend }),
      (error: unknown) => post({ kind: "unavailable", host, reason: messageOf(error) }),
    );
  },
  openSurface,
  swapSurfaceCanvas,
  resizeSurface,
  parkSurface,
  layoutSurface,
  closeSurface,
  setSurfaceImage,
  dropSurfaceImage,
  observePresented(id, observer) {
    const pane = panes.get(id);
    if (pane) pane.presentation = observer;
  },
  openPane(id, surface, report) {
    if (panes.has(id) || !surfaces.has(surface)) return;
    const pane = newPane(id, report, surface);
    panes.set(pane.id, pane);
    // A layout may have placed this pane before it opened.
    pane.placed =
      surfaces.get(surface)?.placements.some((placement) => placement.pane === id) ?? false;
    open(pane);
  },
  setLook(id, look) {
    const pane = updated(id);
    if (!pane) return;
    if (pane.renderer) lookOnSlot(pane.renderer, look);
    pane.look = look;
    syncBlink(pane);
    markDirty(pane);
  },
  attachScreen(id, buffer) {
    const pane = updated(id);
    if (!pane) return;
    attachScreen(pane, buffer);
    markDirty(pane);
  },
  putKittyImage(id, image) {
    const pane = updated(id);
    if (!pane) return;
    if (pane.renderer) putKittyImage(pane.renderer, image);
    const kept = pane.kittyImages.get(image.image);
    if (!kept || kept.generation <= image.generation) pane.kittyImages.set(image.image, image);
    markDirty(pane);
  },
  pushOverlay(id, overlay) {
    const pane = updated(id);
    if (!pane) return;
    pane.pendingOverlay = overlay;
    pane.overlay = overlay;
    markDirty(pane);
  },
  closePane(id) {
    const pane = updated(id);
    if (pane) close(pane);
  },
  readText(id, readId) {
    const pane = panes.get(id);
    if (!pane) return;
    pane.reads.push(readId);
    if (!pane.dirty || !pane.placed) answerReads(pane);
  },
  noteInput(id) {
    const pane = panes.get(id);
    if (pane) noteInput(pane);
  },
  poolStats() {
    return poolStats(panes.values());
  },
  storeLocalFonts,
};
