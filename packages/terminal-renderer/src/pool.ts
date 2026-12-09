// ActiveRendererPool (ADR-0049 decision 3): main-thread `WebRenderer` slots (grid, scene, GPU instance buffers) are bounded by the
// stage, not by the number of open panes. Only panes placed on a surface layout bind a slot; the pool keeps at most
// ACTIVE_RENDERER_SLOTS slots in least-recently-used order, growing past that only while one layout places more panes at once and
// shrinking back as soon as those panes leave the stage. Binding runs inside the draw batch of the layout that placed the pane, so a
// cold slot is filled from the screen SAB and submitted in the same call stack as the switch (zero intermediate frames).
import type { WebRenderer, WebSurface } from "#wasm";

import { wasmMemoryBytes } from "./device.ts";
import { resetScreenSync } from "./screen-source.ts";
import type { Pane } from "./state.ts";

/** Renderer slots kept warm across switches (ADR-0049 decision 3). */
export const ACTIVE_RENDERER_SLOTS = 12;

/** Diagnostics for tests and dev instrumentation. */
export interface RendererPoolStats {
  /** Panes currently holding a `WebRenderer` slot. */
  readonly slots: number;
  readonly capacity: number;
  /** Panes with an armed screen watcher (only panes placed on a visible stage). */
  readonly watching: number;
  /** Renderer wasm linear memory in bytes (high-water mark; undefined before the module loads). */
  readonly wasmBytes: number | undefined;
}

/** Slot holders, least recently used first (Map iteration order). */
const bound = new Map<number, Pane>();

/** Hooks the pool calls when a pane gains or loses its slot (wired by core.ts: looks, kitty pixels, watchers). */
export interface SlotHooks {
  /** Fill a freshly bound slot with the pane's look, overlay, cursor blink phase, and kitty pixels. */
  fill(pane: Pane, renderer: WebRenderer): void;
  /** The pane lost its slot: stop anything tied to it (screen watcher). */
  released(pane: Pane): void;
}

let hooks: SlotHooks | undefined;

export function setSlotHooks(next: SlotHooks): void {
  hooks = next;
}

function touch(pane: Pane) {
  bound.delete(pane.id);
  bound.set(pane.id, pane);
}

/** Take the slot away from `pane` and return its renderer (the caller reuses or frees it). */
function unbind(pane: Pane): WebRenderer | undefined {
  const renderer = pane.renderer;
  bound.delete(pane.id);
  pane.renderer = undefined;
  pane.prepared = false;
  hooks?.released(pane);
  return renderer;
}

/** Least recently used slot holder that is not placed on any stage. */
function coldest(): Pane | undefined {
  for (const pane of bound.values()) if (!pane.placed) return pane;
  return undefined;
}

/**
 * Bind a renderer slot to a placed pane: reuse its own slot (hot), take the coldest unplaced slot on the same surface once the pool
 * is full (cold), or open a new one. Synchronous; throws if the surface cannot open a pane.
 */
export function bindSlot(pane: Pane, surface: WebSurface): WebRenderer {
  if (pane.renderer) {
    touch(pane);
    return pane.renderer;
  }
  let renderer: WebRenderer | undefined;
  if (bound.size >= ACTIVE_RENDERER_SLOTS) {
    const victim = coldest();
    if (victim) {
      const taken = unbind(victim);
      // A slot belongs to the surface that opened it (WebGL2 contexts are per surface).
      if (taken && victim.surface === pane.surface) {
        taken.clearKitty();
        renderer = taken;
      } else taken?.free();
    }
  }
  renderer ??= surface.pane();
  pane.renderer = renderer;
  pane.prepared = false;
  bound.set(pane.id, pane);
  if (pane.screen) resetScreenSync(pane.screen);
  hooks?.fill(pane, renderer);
  return renderer;
}

/** Free slots of unplaced panes beyond capacity (after a scene with more than 12 panes leaves the stage). */
export function trimSlots(): void {
  while (bound.size > ACTIVE_RENDERER_SLOTS) {
    const victim = coldest();
    if (!victim) return;
    unbind(victim)?.free();
  }
}

/** Pane closed: free its slot. */
export function releaseSlot(pane: Pane): void {
  if (!bound.has(pane.id) && !pane.renderer) return;
  unbind(pane)?.free();
}

export function poolStats(panes: Iterable<Pane>): RendererPoolStats {
  let watching = 0;
  for (const pane of panes) if (pane.screen?.watching) watching += 1;
  return {
    slots: bound.size,
    capacity: ACTIVE_RENDERER_SLOTS,
    watching,
    wasmBytes: wasmMemoryBytes(),
  };
}
