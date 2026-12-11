import type { KittyImagePixels } from "@sigo/terminal-vt/engine";

// Shared base for the renderer module: messages sent back to pane consumers, plus state maps for every pane and single surface.
// Runs on the main thread (ADR-0028); events go directly back to client via setOutlet.
import type { WebRenderer, WebSurface } from "#wasm";

import type { PresentationObserver } from "./client-types.ts";
import type {
  RendererBackend,
  RendererEvent,
  RendererLook,
  RendererOverlay,
  SurfaceChromeDraw,
  SurfaceIcon,
  SurfacePlacement,
} from "./contract.ts";
import type { PaneScreen } from "./screen-source.ts";

/** State of a pane inside the renderer module. */
export interface Pane {
  readonly id: number;
  readonly report: boolean;
  /** Renderer slot from the ActiveRendererPool (pool.ts): bound only while placed on a stage or kept warm among the 12 most recent. */
  renderer: WebRenderer | undefined;
  /** Placed in its surface's current layout on an unparked stage: only placed panes draw, watch their screen, or blink. */
  placed: boolean;
  /** `ready` was posted (the pane's surface is ready). */
  opened: boolean;
  look: RendererLook | undefined;
  /** Latest pending interactive overlay snapshot (coalesced per frame; each overlay is a full snapshot). */
  pendingOverlay: RendererOverlay | undefined;
  /** Latest overlay snapshot, re-applied when the pane binds a fresh slot. */
  overlay: RendererOverlay | undefined;
  /** Count of pane updates received, including openOnSurface and excluding text reads; reported back with rendered. */
  received: number;
  /** Number of pulls from screen SAB and total pull duration since the last report. */
  applied: number;
  applyMs: number;
  dirty: boolean;
  /** Whether at least one prepare has completed (avoids redundant prepare for clean visible panes). */
  prepared: boolean;
  failed: boolean;
  /** Stops the cursor blink cadence; undefined when not blinking. */
  stopBlink: (() => void) | undefined;
  blinkOn: boolean;
  /** Screen SAB input (SIGO-285): cells are read from it. */
  screen: PaneScreen | undefined;
  /** Read-text requests waiting for this frame to finish drawing. */
  readonly reads: number[];
  presentation?: PresentationObserver | undefined;
  /** ID of the single surface this pane is opened on (SIGO-286). */
  readonly surface: number;
  /** Kitty image pixels of the attached screen by image id (SIGO-304): kept so a rebound slot can draw them on its first frame. */
  readonly kittyImages: Map<number, KittyImagePixels>;
}

/** A single surface (SIGO-286): all main-area panes draw on it. */
export interface Surface {
  readonly id: number;
  readonly backend: RendererBackend;
  target: WebSurface | undefined;
  /** Canvas or size received before the surface target was ready. */
  pendingCanvas: HTMLCanvasElement | undefined;
  pendingSize: { width: number; height: number } | undefined;
  /** Panes to draw this frame, in the order given by layout. */
  placements: readonly SurfacePlacement[];
  /** Native pane chrome drawn above the panes this frame (title bars, divider accent lines, drag dims; SIGO-529). */
  chrome: readonly SurfaceChromeDraw[];
  /** Icon definitions received for this surface, and those already defined on its target. */
  readonly icons: Map<number, SurfaceIcon>;
  readonly definedIcons: Set<number>;
  /** Cached chrome sprites are stale (tokens or UI font changed): cleared before the next draw. */
  clearChrome: boolean;
  /** Sequence number of the latest layout (reported back by presented). */
  seq: number;
  /** Sequence number of the latest layout committed to screen. */
  presentedSeq: number;
  /** Layout changed; redraw the entire surface. */
  dirty: boolean;
  /** Surface is parked on a 1x1 canvas while its workbench layer is hidden (SIGO-462). */
  parked?: boolean;
  failed: boolean;
}

export const panes: Map<number, Pane> = new Map();
export const surfaces: Map<number, Surface> = new Map();

type Outlet = (event: RendererEvent) => void;

/** No consumer attached before client connects (client calls setOutlet before sending messages so no events are lost). */
let outlet: Outlet | undefined;

/** Attach the destination for client events. */
export function setOutlet(next: Outlet): void {
  outlet = next;
}

export function post(event: RendererEvent): void {
  outlet?.(event);
}

export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function fail(pane: Pane, error: unknown): void {
  if (pane.failed) return;
  pane.failed = true;
  post({ kind: "error", pane: pane.id, message: messageOf(error) });
}
