import type { KittyImagePixels } from "@sigo/terminal-vt/engine";

// Public types for the renderer client: pane renderer, renderer host, and their options and events. Re-exported verbatim by client.ts.
// All panes render onto a single canvas (SIGO-286); see surface.ts.
import type {
  RendererBackend,
  RendererBackendPreference,
  RendererEvent,
  RendererLocalFont,
  RendererLook,
  RendererOverlay,
  SurfaceImagePlacement,
  SurfacePlacement,
} from "./contract.ts";
import type { RendererPoolStats } from "./pool.ts";
import type { TerminalRendererSurface } from "./surface.ts";

/** Timing report for a single rendered frame. */
export type RenderedEvent = Omit<Extract<RendererEvent, { kind: "rendered" }>, "pane">;

/** Events delivered to pane consumers (pane index stripped; module-level backend events are excluded). */
export type TerminalRendererEvent =
  | { readonly kind: "ready" }
  | { readonly kind: "unavailable"; readonly reason: string }
  | { readonly kind: "error"; readonly message: string }
  | RenderedEvent;

/** Appearance supplied by the view: the look needed by the renderer module plus grid columns/rows (to size the canvas). */
export type TerminalRendererLook = RendererLook & {
  readonly cols: number;
  readonly rows: number;
};

export type TerminalRendererStatus =
  | { readonly kind: "ready" }
  | { readonly kind: "unavailable"; readonly reason: string };

export interface TerminalRendererOptions {
  /** Emit a timing report (`rendered` event) for every drawn frame; for performance gates and tests, off by default. */
  readonly report?: boolean;
  /** Receives every validated event for this pane. */
  readonly onEvent?: (event: TerminalRendererEvent) => void;
}

export interface TerminalRendererHostOptions {
  /** Select backend: auto (default) tries WebGPU first and falls back to WebGL2 if no adapter is available; webgl2 forces fallback (testing/troubleshooting). */
  readonly backend?: RendererBackendPreference;
  /** Loads the renderer module; defaults to the bundled core.js. Passed explicitly when tests run from source. */
  readonly loadCore?: () => Promise<RendererCore>;
}

/**
 * The renderer module (core.ts `renderer`): runs on the main thread and is called directly by the host (ADR-0028: main-thread submission so the single canvas presents in the same frame as DOM;
 * parsing remains in the parser worker). IDs are page-unique; unknown pane or surface IDs are ignored.
 */
export interface RendererCore {
  /** Destination for events; set before any other call so none are lost. */
  setOutlet(outlet: (event: RendererEvent) => void): void;
  /** Select the backend for a host; answers with a `backend` (or host-level `unavailable`) event. */
  init(host: number, preference: RendererBackendPreference): void;
  openSurface(surface: number, canvas: HTMLCanvasElement, backend: RendererBackend): void;
  swapSurfaceCanvas(surface: number, canvas: HTMLCanvasElement): void;
  resizeSurface(surface: number, width: number, height: number, canvas?: HTMLCanvasElement): void;
  /** Park a hidden surface onto a 1x1 backing target and clear active placements without dropping pane renderers (SIGO-462). */
  parkSurface(surface: number, parkCanvas?: HTMLCanvasElement): void;
  layoutSurface(
    surface: number,
    seq: number,
    placements: readonly SurfacePlacement[],
    images: readonly SurfaceImagePlacement[],
  ): void;
  closeSurface(surface: number): void;
  /**
   * Copy the top-left `width` x `height` device pixels of a Canvas 2D `<canvas>` into chrome image `image` on the surface (SIGO-303).
   * The copy happens now (or once the surface is ready, from the same canvas); the image is drawn where the next layout places it.
   */
  setSurfaceImage(
    surface: number,
    image: number,
    canvas: HTMLCanvasElement,
    width: number,
    height: number,
  ): void;
  dropSurfaceImage(surface: number, image: number): void;
  openPane(pane: number, surface: number, report: boolean): void;
  setLook(pane: number, look: RendererLook): void;
  /** Attach (or detach with null) the parser worker's screen SAB. */
  attachScreen(pane: number, buffer: SharedArrayBuffer | null): void;
  pushOverlay(pane: number, overlay: RendererOverlay): void;
  /** Pixels of a kitty image placed on the attached screen (SIGO-304); drawn where the screen's placements put it. */
  putKittyImage(pane: number, image: KittyImagePixels): void;
  closePane(pane: number): void;
  /** Read the text drawn on a pane; answers with a `text` event carrying `readId`. */
  readText(pane: number, readId: number): void;
  observePresented(pane: number, observer: PresentationObserver | undefined): void;
  /** Local input was sent from this pane: its output within the interactive window draws without coalescing (ADR-0047 decision 6). */
  noteInput(pane: number): void;
  /** ActiveRendererPool diagnostics (ADR-0047 decision 3). */
  poolStats(): RendererPoolStats;
  storeLocalFonts(family: string, fonts: readonly RendererLocalFont[]): void;
}

/** Called after the visible pane's frame is submitted. Read the submitted text synchronously inside the callback if needed. */
export type PresentationObserver = (frame: number, readText: () => string) => void;

/** One call into the renderer module; queued by the host until the module has loaded. */
export type CoreCommand = (core: RendererCore) => void;

export interface TerminalRenderer {
  /** Places a transparent placeholder canvas (matching cell dimensions) in the container; content renders on the single canvas. May be called only once. */
  attach(container: HTMLElement): void;
  configure(look: TerminalRendererLook): void;
  /** Interaction overlay (SIGO-185): applied before the next draw (structured-cloned so the caller may retain ownership). */
  overlay(state: RendererOverlay): void;
  /**
   * Reads the parser worker's screen SAB directly (SIGO-285, ADR-0028): the renderer draws automatically when the frame counter changes; call again if the screen swaps to a new SAB,
   * or pass null to detach.
   */
  attachScreen(buffer: SharedArrayBuffer | null): void;
  /** Pixels of a kitty image from the parser worker (SIGO-304); attaching a new screen drops earlier pixels. */
  putKittyImage(image: KittyImagePixels): void;
  /** Resolves to ready once the renderer module creates this pane on the single canvas; resolves to unavailable if neither WebGPU nor WebGL2 is available or wasm is not built. */
  readonly status: Promise<TerminalRendererStatus>;
  /**
   * Resolves with the frame timing report once all appearance, overlay, and published screen SAB contents so far are drawn (GPU work complete);
   * rejects on renderer error. Requires `report: true` (for tests and performance gates). The pane only renders while in the single canvas layout.
   */
  whenRendered(signal?: AbortSignal): Promise<RenderedEvent>;
  /** Most recently submitted draw appearance, including the canvas's effective DPR and grid. */
  readonly appearance?: TerminalRendererLook | undefined;
  /** Reads screen text drawn on this pane (trailing spaces per line and trailing blank lines stripped; waits if a draw is pending). For acceptance tests and dev instrumentation. */
  readText(): Promise<string>;
  observePresented(observer: PresentationObserver): () => void;
  /** Local input was just sent from this pane: output in the next 200 ms draws immediately instead of on the shared tick. */
  noteInput(): void;
  dispose(): void;
}

/** One renderer host: one renderer module (main thread) and one GPU device, driving all single-canvas surfaces created on it. */
export interface TerminalRendererHost {
  /** Backend chosen by the renderer module (selected when the first single canvas opens; resolves to undefined if none is available). */
  readonly backend: Promise<RendererBackend | undefined>;
  /** Number of open panes. */
  readonly panes: number;
  /** ActiveRendererPool diagnostics of the page's renderer module; undefined until the module has loaded. */
  poolStats(): RendererPoolStats | undefined;
  /** Opens a single canvas (SIGO-286): all panes in the main area render onto it. */
  createSurface(): TerminalRendererSurface;
  /** Closes all panes and stops messaging the renderer module. */
  dispose(): void;
}
