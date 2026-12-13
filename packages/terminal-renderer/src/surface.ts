// Main-thread side of the single surface (ADR-0028, SIGO-286): all main-area panes draw onto one canvas and one GPU
// context, with the renderer submitting on the main thread (composited in the same frame as the DOM).
// - Canvas: a single `<canvas>` spans the top-left of the caller's container with `pointer-events: none`, transparent
//   outside panes. Pixel size rounds container dimensions up to 256 CSS px steps and only updates when growing or when
//   DPR changes (new canvas on WebGPU, resize on WebGL2): dragging dividers or shrinking the window never resizes the
//   canvas, avoiding stretched frames and avoiding over-allocating texture pixels for the full monitor.
// - Layout: on every reflow, the caller (workbench layout engine) provides the full list of panes and placements for the
//   frame, and the renderer draws them immediately; omitted panes still receive content without being drawn.
// - Panes: each pane gets a renderer (implementing @sigo/terminal-view's ExternalTerminalRenderer) that creates no canvas
//   on attach, placing only a transparent placeholder canvas sized to the grid for DOM lookup and screenshot cropping.
//   Content is read directly from the screen SAB (ADR-0028).
// - Native chrome (SIGO-529, ADR-0049 decision 2): the caller injects design tokens once (and on theme or UI font changes) and passes each
//   visible pane's structured title bar content, divider accent lines, and drag dims with every layout; the renderer lays them out and draws
//   them in the same pass as the panes, so title bars and terminal content move on the same frame while the DOM keeps only the accessible layer.
import type { PaneSink } from "./attached.ts";
import { ChromePainter, type SurfaceChromeLayout } from "./chrome-paint.ts";
import type { ChromeTokens } from "./chrome.ts";
import type { CoreCommand, TerminalRenderer, TerminalRendererOptions } from "./client-types.ts";
import type {
  RendererBackend,
  RendererEvent,
  SurfacePlacement,
  SurfaceRadius,
  SurfaceScale,
} from "./contract.ts";
export type { SurfaceRadius, SurfaceScale } from "./contract.ts";
import { watchDevicePixelRatio } from "./dpr.ts";
import { openSurfacePane } from "./surface-pane.ts";

/** CSS pixel rectangle relative to the surface container. */
export interface SurfaceRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** Placement of one pane for this frame: clip rect (pane viewport), grid origin relative to clip, optional corner radii (CSS px), and optional visual scale. */
export interface SurfacePane {
  readonly renderer: TerminalRenderer;
  readonly clip: SurfaceRect;
  readonly origin: { readonly x: number; readonly y: number };
  readonly radius?: SurfaceRadius;
  readonly scale?: SurfaceScale;
}

/** One frame of the surface: panes plus native chrome (title bars, divider accent lines, drag dims) drawn above them in the same pass. */
export interface SurfaceLayout extends SurfaceChromeLayout {
  /** Container CSS dimensions (the canvas covers at least this size). */
  readonly width: number;
  readonly height: number;
  readonly panes: readonly SurfacePane[];
}

export interface TerminalRendererSurface {
  /** Attach the surface canvas into a container (must be positioned). May only be called once. */
  attach(container: HTMLElement): void;
  /**
   * Synchronously park (`true`) or unpark (`false`) this surface for hidden workbench layers (SIGO-462):
   * parking shrinks the backing swapchain to a `1x1` park canvas and ignores layout allocations while preserving
   * `WebSurface`, pane SAB bindings, grid buffers, and Kitty textures; unparking lets the next `layout()` swap back
   * to a full-size `<canvas>` and submit in the same synchronous call stack.
   */
  setParked(parked: boolean): void;
  /** Create a pane renderer backed by this surface. */
  createRenderer(options?: TerminalRendererOptions): TerminalRenderer;
  /**
   * Design tokens for native pane chrome (SIGO-529): set on start and whenever the theme, UI font, or loaded fonts change; redraws the
   * latest layout. Without tokens no title bars are drawn.
   */
  setChromeTokens(tokens: ChromeTokens | undefined): void;
  /** Provide the complete set of panes and placements for this frame; returns the layout sequence number. */
  layout(frame: SurfaceLayout): number;
  /** Resolves when a frame with layout seq >= `seq` finishes drawing (with frame draw time); rejects if the surface is disposed. */
  whenPresented(seq: number): Promise<{ seq: number; drawMs: number }>;
  dispose(): void;
}

/** Step granularity for rounding canvas CSS dimensions so slight container growth avoids reallocating the canvas. */
const CANVAS_STEP = 256;

export interface SurfaceWiring {
  readonly surface: number;
  readonly backend: Promise<RendererBackend | undefined>;
  /** Call into the renderer module (queued by the host until it has loaded). */
  run(command: CoreCommand): void;
  /** The surface was closed: the host drops its routing. */
  closed(): void;
  nextPane(): number;
  loadLocalFonts(family: string): Promise<void>;
  register(pane: number, sink: PaneSink): void;
  unregister(pane: number): void;
  onPresented(listener: (event: Extract<RendererEvent, { kind: "presented" }>) => void): void;
}

const MAX_DEVICE_RADIUS = 16_384;

function scaleRadius(value: number, dpr: number): number {
  const scaled = value * dpr;
  if (!Number.isFinite(scaled) || scaled <= 0) return 0;
  return Math.min(scaled, MAX_DEVICE_RADIUS);
}

function roundUp(value: number) {
  return Math.max(CANVAS_STEP, Math.ceil(value / CANVAS_STEP) * CANVAS_STEP);
}

/** Explicitly unconfigure and zero an outgoing WebGPU canvas so Dawn/Metal swapchain IOSurfaces release without waiting for V8 GC. */
function releaseWebgpuCanvas(old: HTMLCanvasElement) {
  try {
    (old.getContext("webgpu") as { unconfigure?: () => void } | null)?.unconfigure?.();
  } catch {
    // Ignore when the context was never configured.
  }
  old.width = 0;
  old.height = 0;
  old.remove();
}

function styleSurfaceCanvas(target: HTMLCanvasElement, width: number, height: number) {
  target.dataset.terminalSurface = "";
  Object.assign(target.style, {
    position: "absolute",
    left: "0",
    top: "0",
    width: `${width}px`,
    height: `${height}px`,
    pointerEvents: "none",
    zIndex: "1",
  } satisfies Partial<CSSStyleDeclaration>);
}

export function openSurface(wiring: SurfaceWiring): TerminalRendererSurface {
  const { surface } = wiring;
  let container: HTMLElement | undefined;
  let canvas: HTMLCanvasElement | undefined;
  let parkCanvas: HTMLCanvasElement | undefined;
  /** Current canvas CSS dimensions and DPR (pixel size = CSS * DPR). */
  let size: { width: number; height: number; dpr: number } | undefined;
  let backend: RendererBackend | undefined;
  let opened = false;
  let parked = false;
  let disposed = false;
  let seq = 0;
  let presented = 0;
  let latest: SurfaceLayout | undefined;
  const queued: CoreCommand[] = [];
  const waiters: {
    seq: number;
    resolve(value: { seq: number; drawMs: number }): void;
    reject(error: Error): void;
  }[] = [];
  const ids = new WeakMap<TerminalRenderer, number>();
  const painter = new ChromePainter();

  const send = (command: CoreCommand) => {
    if (disposed) return;
    if (opened) wiring.run(command);
    else queued.push(command);
  };

  wiring.onPresented((event) => {
    presented = Math.max(presented, event.seq);
    for (let index = waiters.length - 1; index >= 0; index -= 1) {
      const waiter = waiters[index];
      if (!waiter || waiter.seq > presented) continue;
      waiters.splice(index, 1);
      waiter.resolve({ seq: event.seq, drawMs: event.drawMs });
    }
  });

  function getParkCanvas(): HTMLCanvasElement {
    if (!parkCanvas) {
      parkCanvas = document.createElement("canvas");
      parkCanvas.width = 1;
      parkCanvas.height = 1;
    } else {
      parkCanvas.width = 1;
      parkCanvas.height = 1;
    }
    return parkCanvas;
  }

  /** Create a fresh canvas in the container and hand it to the renderer. */
  function freshCanvas(width: number, height: number, dpr: number) {
    const next = document.createElement("canvas");
    next.width = Math.max(1, Math.round(width * dpr));
    next.height = Math.max(1, Math.round(height * dpr));
    styleSurfaceCanvas(next, width, height);
    container?.prepend(next);
    canvas = next;
    return next;
  }

  /** Open or swap this surface onto its 1x1 parked target so full-size swapchain memory is freed while pane renderers stay alive. */
  function parkNow() {
    const chosen = backend;
    if (!chosen || disposed) return;
    if (chosen === "webgpu") {
      const target = getParkCanvas();
      const previous = canvas;
      canvas = undefined;
      size = undefined;
      if (!opened) {
        wiring.run((core) => core.openSurface(surface, target, "webgpu"));
        wiring.run((core) => core.parkSurface(surface, target));
        opened = true;
        for (const command of queued.splice(0)) wiring.run(command);
      } else {
        wiring.run((core) => core.parkSurface(surface, target));
      }
      if (previous) releaseWebgpuCanvas(previous);
      return;
    }
    // WebGL2 context stays bound to its single HTMLCanvasElement: detach it from the DOM and shrink its backbuffer to 1x1 while parked,
    // then resize before re-inserting on unpark so the compositor mounts a fresh 1x-sized texture layer without a 1-frame resize gap.
    size = undefined;
    if (!opened) {
      const target = document.createElement("canvas");
      target.width = 1;
      target.height = 1;
      styleSurfaceCanvas(target, 1, 1);
      canvas = target;
      wiring.run((core) => core.openSurface(surface, target, "webgl2"));
      wiring.run((core) => core.parkSurface(surface, target));
      opened = true;
      for (const command of queued.splice(0)) wiring.run(command);
      return;
    }
    canvas?.remove();
    wiring.run((core) => core.parkSurface(surface, canvas));
  }

  /** Ensure the canvas covers the container; only recreate/resize when growing or when DPR changes. */
  function ensureCanvas(width: number, height: number) {
    const chosen = backend;
    if (!container || !chosen || disposed) return;
    const dpr = window.devicePixelRatio || 1;
    const wanted = {
      width: roundUp(width),
      height: roundUp(height),
    };
    if (
      size &&
      size.dpr === dpr &&
      size.width >= width &&
      size.height >= height &&
      canvas?.isConnected
    )
      return;
    const next = {
      width: Math.max(wanted.width, size?.dpr === dpr ? size.width : 0),
      height: Math.max(wanted.height, size?.dpr === dpr ? size.height : 0),
      dpr,
    };
    if (!opened) {
      const target = freshCanvas(next.width, next.height, dpr);
      wiring.run((core) => core.openSurface(surface, target, chosen));
      opened = true;
      for (const command of queued.splice(0)) wiring.run(command);
    } else if (chosen === "webgl2") {
      // GL context is bound to the canvas: resize pixels while detached (if unparking), then ensure CSS dimensions and DOM attachment.
      const target = canvas ?? freshCanvas(next.width, next.height, dpr);
      const pixelWidth = Math.round(next.width * dpr);
      const pixelHeight = Math.round(next.height * dpr);
      send((core) => core.resizeSurface(surface, pixelWidth, pixelHeight, target));
      styleSurfaceCanvas(target, next.width, next.height);
      if (target.parentElement !== container) container.prepend(target);
    } else {
      const previous = canvas;
      const target = freshCanvas(next.width, next.height, dpr);
      send((core) => core.swapSurfaceCanvas(surface, target));
      if (previous && previous !== target) releaseWebgpuCanvas(previous);
    }
    size = next;
  }

  function applyLayout(frame: SurfaceLayout) {
    ensureCanvas(frame.width, frame.height);
    const dpr = size?.dpr ?? (window.devicePixelRatio || 1);
    const panes: SurfacePlacement[] = [];
    for (const { renderer, clip, origin, radius, scale } of frame.panes) {
      const pane = ids.get(renderer);
      if (pane === undefined) continue;
      // Round edges to device pixels to match the edges the layout engine gives DOM cards.
      const x0 = Math.round(clip.x * dpr);
      const y0 = Math.round(clip.y * dpr);
      const x1 = Math.round((clip.x + clip.width) * dpr);
      const y1 = Math.round((clip.y + clip.height) * dpr);
      const scaledRadius =
        radius && (radius.tl > 0 || radius.tr > 0 || radius.br > 0 || radius.bl > 0)
          ? {
              tl: scaleRadius(radius.tl, dpr),
              tr: scaleRadius(radius.tr, dpr),
              br: scaleRadius(radius.br, dpr),
              bl: scaleRadius(radius.bl, dpr),
            }
          : undefined;
      const validScale =
        scale &&
        Number.isFinite(scale.x) &&
        Number.isFinite(scale.y) &&
        scale.x > 0 &&
        scale.y > 0 &&
        (scale.x !== 1 || scale.y !== 1)
          ? { x: scale.x, y: scale.y }
          : undefined;
      panes.push({
        pane,
        x: x0,
        y: y0,
        width: Math.max(0, x1 - x0),
        height: Math.max(0, y1 - y0),
        originX: Math.round(origin.x * dpr),
        originY: Math.round(origin.y * dpr),
        ...(scaledRadius && { radius: scaledRadius }),
        ...(validScale && { scale: validScale }),
      });
    }
    const chrome = painter.paint(frame, dpr);
    const layoutSeq = seq;
    send((core) => core.layoutSurface(surface, layoutSeq, panes, chrome));
  }

  void wiring.backend.then((chosen) => {
    backend = chosen;
    if (!chosen || disposed) return;
    // The backend is chosen after the wasm module loaded, so the UI text engine that lays out title bars is ready now.
    wiring.run((core) => {
      const engine = core.chromeText();
      if (engine) painter.setTextEngine(engine);
    });
    if (parked) parkNow();
    else if (latest) applyLayout(latest);
  });
  const stopWatchingDpr = watchDevicePixelRatio(() => {
    if (!parked && latest) applyLayout(latest);
  });

  return {
    attach(target) {
      if (container) throw new Error("单画布已放进容器");
      container = target;
      if (parked) parkNow();
      else if (latest) applyLayout(latest);
    },
    setParked(nextParked) {
      if (disposed || parked === nextParked) return;
      parked = nextParked;
      if (parked) parkNow();
    },
    createRenderer(options = {}) {
      const pane = wiring.nextPane();
      const renderer = openSurfacePane({
        pane,
        surface,
        options,
        backend: wiring.backend,
        send,
        loadLocalFonts: (family) => wiring.loadLocalFonts(family),
        register: (sink) => wiring.register(pane, sink),
        unregister: () => wiring.unregister(pane),
      });
      ids.set(renderer, pane);
      return renderer;
    },
    setChromeTokens(tokens) {
      if (disposed || painter.tokens === tokens) return;
      painter.setTokens(tokens);
      if (!parked && latest) {
        seq += 1;
        applyLayout(latest);
      }
    },
    layout(frame) {
      seq += 1;
      latest = frame;
      if (!parked) applyLayout(frame);
      return seq;
    },
    whenPresented(target) {
      if (disposed) return Promise.reject(new Error("单画布已释放"));
      if (presented >= target) return Promise.resolve({ seq: presented, drawMs: 0 });
      return new Promise((resolve, reject) => waiters.push({ seq: target, resolve, reject }));
    },
    dispose() {
      if (disposed) return;
      if (opened) wiring.run((core) => core.closeSurface(surface));
      wiring.closed();
      disposed = true;
      stopWatchingDpr();
      if (canvas) {
        if (backend === "webgpu") releaseWebgpuCanvas(canvas);
        else canvas.remove();
        canvas = undefined;
      }
      if (parkCanvas) {
        releaseWebgpuCanvas(parkCanvas);
        parkCanvas = undefined;
      }
      for (const waiter of waiters.splice(0)) waiter.reject(new Error("单画布已释放"));
    },
  };
}
