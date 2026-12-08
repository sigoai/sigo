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
import { answerReads, markDirty, nextFrame } from "./frames.ts";
import {
  closeSurface,
  dropSurfaceImage,
  layoutSurface,
  openSurface,
  parkSurface,
  resizeSurface,
  setSurfaceImage,
  surfaceReady,
  swapSurfaceCanvas,
} from "./gpu-surfaces.ts";
import { openScreen, watchScreen } from "./screen-source.ts";
import { fail, messageOf, panes, post, setOutlet, surfaces } from "./state.ts";
import type { Pane } from "./state.ts";

const CURSOR_CODES = { block: 0, bar: 1, underline: 2 } as const;

/** Half-period of cursor blink (matches CanvasRenderer's 530ms). */
const BLINK_INTERVAL_MS = 530;

function applyLook(pane: Pane, target: WebRenderer, next: RendererLook) {
  const familyChanged = pane.look?.fontFamily !== next.fontFamily;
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
  if (familyChanged || fresh) registerLocalFonts(target, next.fontFamily);
}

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

/** Cursor blink: toggle only the cursor instance's on/off phase and draw a frame (cells are not rebuilt). Steady on when not blinking. */
function applyBlink(pane: Pane, enabled: boolean) {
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

async function open(pane: Pane) {
  let renderer: WebRenderer;
  try {
    const surface = await surfaceReady(pane.surface);
    if (!surface) throw new Error("单画布不可用");
    renderer = surface.pane();
  } catch (error) {
    post({ kind: "unavailable", pane: pane.id, reason: messageOf(error) });
    return;
  }
  if (!panes.has(pane.id)) {
    renderer.free();
    return;
  }
  pane.renderer = renderer;
  if (pane.look) {
    const { look } = pane;
    pane.look = undefined;
    applyLook(pane, renderer, look);
    pane.look = look;
  }
  renderer.setCursorBlink(pane.blinkOn);
  for (const image of pane.kittyImages.splice(0)) putKittyImage(renderer, image);
  post({ kind: "ready", pane: pane.id });
  markDirty(pane);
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
  pane.kittyImages.length = 0;
  pane.renderer?.clearKitty();
  if (!buffer) return;
  try {
    const screen = openScreen(buffer);
    pane.screen = screen;
    watchScreen(
      screen,
      () => {
        if (panes.get(pane.id) === pane) markDirty(pane);
      },
      nextFrame,
    );
  } catch (error) {
    fail(pane, error);
  }
}

function close(pane: Pane) {
  attachScreen(pane, null);
  panes.delete(pane.id);
  applyBlink(pane, false);
  pane.pendingOverlay = undefined;
  // Release this pane's GPU resources (instance buffers, etc.); shared device, surface, and atlas remain for other panes.
  pane.renderer?.free();
  pane.renderer = undefined;
}

function newPane(id: number, report: boolean, surface: number): Pane {
  return {
    id,
    report,
    renderer: undefined,
    look: undefined,
    pendingOverlay: undefined,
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
    kittyImages: [],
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
    void open(pane);
  },
  setLook(id, look) {
    const pane = updated(id);
    if (!pane) return;
    if (pane.renderer) applyLook(pane, pane.renderer, look);
    pane.look = look;
    applyBlink(pane, look.cursorBlink);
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
    else pane.kittyImages.push(image);
    markDirty(pane);
  },
  pushOverlay(id, overlay) {
    const pane = updated(id);
    if (!pane) return;
    pane.pendingOverlay = overlay;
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
    if (!pane.dirty) answerReads(pane);
  },
  storeLocalFonts,
};
