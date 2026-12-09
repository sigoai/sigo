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
// - Chrome images (SIGO-303): the caller paints pane title bars into Canvas 2D bitmaps and places them with each layout; they draw in the same pass
//   as the panes, so title bars and terminal content move on the same frame while the DOM keeps only the transparent accessible layer.
import { HEADER } from "@sigo/terminal-vt/screen";

import { registerAttached } from "./attached.ts";
import type { PaneSink } from "./attached.ts";
import type {
  CoreCommand,
  RenderedEvent,
  TerminalRenderer,
  TerminalRendererEvent,
  TerminalRendererLook,
  TerminalRendererOptions,
  TerminalRendererStatus,
} from "./client-types.ts";
import type {
  RendererBackend,
  RendererEvent,
  SurfaceImagePlacement,
  SurfacePlacement,
  SurfaceRadius,
  SurfaceScale,
} from "./contract.ts";
export type { SurfaceRadius, SurfaceScale } from "./contract.ts";
import { watchDevicePixelRatio } from "./dpr.ts";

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

/** A chrome image on the single canvas (SIGO-303): a pane title bar painted by the page. */
export interface SurfaceImage {
  /**
   * Copy the top-left `width` x `height` device pixels of a Canvas 2D `<canvas>` into this image; it shows where the next layout places it.
   * Keep the canvas for this image only: before the surface is ready the copy is deferred and taken from the same canvas.
   */
  update(canvas: HTMLCanvasElement, width: number, height: number): void;
  dispose(): void;
}

/** Placement of one chrome image for this frame: top-left relative to the surface container (CSS px), rounded to device pixels like pane clips. */
export interface SurfaceChrome {
  readonly image: SurfaceImage;
  readonly x: number;
  readonly y: number;
}

export interface SurfaceLayout {
  /** Container CSS dimensions (the canvas covers at least this size). */
  readonly width: number;
  readonly height: number;
  readonly panes: readonly SurfacePane[];
  /** Chrome images drawn above the panes (pane title bars); omitted images are kept but not drawn. */
  readonly chrome?: readonly SurfaceChrome[];
}

export interface TerminalRendererSurface {
  /** Attach the surface canvas into a container (must be positioned). May only be called once. */
  attach(container: HTMLElement): void;
  /**
   * Synchronously park (`true`) or unpark (`false`) this surface for hidden workspace layers (SIGO-462):
   * parking shrinks the backing swapchain to a `1x1` park canvas and ignores layout allocations while preserving
   * `WebSurface`, pane SAB bindings, grid buffers, and Kitty textures; unparking lets the next `layout()` swap back
   * to a full-size `<canvas>` and submit in the same synchronous call stack.
   */
  setParked(parked: boolean): void;
  /** Create a pane renderer backed by this surface. */
  createRenderer(options?: TerminalRendererOptions): TerminalRenderer;
  /** Create a chrome image on this surface (SIGO-303). */
  createImage(): SurfaceImage;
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
  const imageIds = new WeakMap<SurfaceImage, number>();
  let nextImage = 1;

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
    const images: SurfaceImagePlacement[] = [];
    for (const { image, x, y } of frame.chrome ?? []) {
      const id = imageIds.get(image);
      if (id === undefined) continue;
      images.push({ image: id, x: Math.round(x * dpr), y: Math.round(y * dpr) });
    }
    const layoutSeq = seq;
    send((core) => core.layoutSurface(surface, layoutSeq, panes, images));
  }

  void wiring.backend.then((chosen) => {
    backend = chosen;
    if (!chosen || disposed) return;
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
    createImage() {
      const id = nextImage;
      nextImage += 1;
      let released = false;
      const image: SurfaceImage = {
        update(canvas, width, height) {
          if (released) return;
          send((core) => core.setSurfaceImage(surface, id, canvas, width, height));
        },
        dispose() {
          if (released) return;
          released = true;
          imageIds.delete(image);
          send((core) => core.dropSurfaceImage(surface, id));
        },
      };
      imageIds.set(image, id);
      return image;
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

/** Placeholder before `status` resolves. */
function ignoreStatus(_status: TerminalRendererStatus) {}

interface SurfacePaneWiring {
  readonly pane: number;
  readonly surface: number;
  readonly options: TerminalRendererOptions;
  readonly backend: Promise<RendererBackend | undefined>;
  send(command: CoreCommand): void;
  loadLocalFonts(family: string): Promise<void>;
  register(sink: PaneSink): void;
  unregister(): void;
}

/** A pane on the shared surface: has no canvas of its own; appearance, overlay, and screen SAB are passed with its pane ID. */
function openSurfacePane(wiring: SurfacePaneWiring): TerminalRenderer {
  const { pane, options } = wiring;
  let container: HTMLElement | undefined;
  let marker: HTMLCanvasElement | undefined;
  let appliedLook: TerminalRendererLook | undefined;
  let lastLook: TerminalRendererLook | undefined;
  let fontFamily: string | undefined;
  let disposed = false;
  let failure: Error | undefined;
  let sent = 0;
  /** Attached screen SAB (for frame counter so whenRendered waits until this frame is painted). */
  let screenWords: Int32Array | undefined;
  let lastRendered: RenderedEvent | undefined;
  let nextRead = 0;
  const reads = new Map<number, (text: string) => void>();
  const waiters: {
    target: number;
    /** Screen SAB frame number to wait for; -1 when no screen is attached. */
    screen: number;
    detach(): void;
    resolve(event: RenderedEvent): void;
    reject(error: Error): void;
  }[] = [];
  let settle: (status: TerminalRendererStatus) => void = ignoreStatus;
  const status = new Promise<TerminalRendererStatus>((resolve) => {
    settle = resolve;
  });

  /** Send one pane update to the module; every update except text reads is counted for `whenRendered`. */
  const send = (command: CoreCommand, counted = true) => {
    if (disposed) return;
    if (counted) sent += 1;
    wiring.send(command);
  };
  send((core) => core.openPane(pane, wiring.surface, options.report ?? false));

  let observers: Set<Parameters<TerminalRenderer["observePresented"]>[0]> | undefined;

  const settleWaiters = () => {
    for (let index = waiters.length - 1; index >= 0; index -= 1) {
      const waiter = waiters[index];
      if (!waiter) continue;
      if (failure) waiter.reject(failure);
      else if (
        lastRendered &&
        lastRendered.seq >= waiter.target &&
        lastRendered.screen >= waiter.screen
      )
        waiter.resolve(lastRendered);
      else continue;
      waiter.detach();
      waiters.splice(index, 1);
    }
  };

  function reportFailure(error: Error) {
    failure = error;
    for (const resolve of reads.values()) resolve("");
    reads.clear();
    settleWaiters();
  }

  wiring.register({
    onEvent(message) {
      if (message.kind === "text") {
        reads.get(message.id)?.(message.text);
        reads.delete(message.id);
        return;
      }
      let event: TerminalRendererEvent | undefined;
      if (message.kind === "ready") {
        event = { kind: "ready" };
        settle({ kind: "ready" });
      } else if (message.kind === "unavailable") {
        event = { kind: "unavailable", reason: message.reason };
        settle(event);
        reportFailure(new Error(`渲染器不可用：${message.reason}`));
      } else if (message.kind === "error") {
        event = { kind: "error", message: message.message };
        reportFailure(new Error(message.message));
      } else if (message.kind === "rendered") {
        const { pane: _pane, kind: _kind, ...rest } = message;
        lastRendered = { kind: "rendered", ...rest };
        event = lastRendered;
      }
      settleWaiters();
      if (event) options.onEvent?.(event);
    },
  });

  const configure = (look: TerminalRendererLook) => {
    lastLook = look;
    if (!container || disposed) return;
    if (marker) {
      marker.style.width = `${look.cols * look.cellWidth}px`;
      marker.style.height = `${look.rows * look.cellHeight}px`;
    }
    if (look.fontFamily !== fontFamily) {
      fontFamily = look.fontFamily;
      void wiring.loadLocalFonts(look.fontFamily);
    }
    appliedLook = look;
    const { cols: _cols, rows: _rows, ...rest } = look;
    send((core) => core.setLook(pane, rest));
  };

  let stopWatchingDpr: (() => void) | undefined;
  void wiring.backend.then((chosen) => {
    if (!chosen && !disposed) settle({ kind: "unavailable", reason: "没有 WebGPU，也没有 WebGL2" });
  });

  const renderer: TerminalRenderer = {
    status,
    attach(target) {
      if (container || disposed) throw new Error("渲染器已接过容器");
      container = target;
      registerAttached(target, renderer);
      // Placeholder canvas: transparent and sized to the grid. Pages locate panes by DOM element (for readText and screenshot
      // cropping), and styles reveal the viewport based on "canvas present in viewport". Use opacity rather than visibility
      // so the placeholder remains "visible" and receives pointer events (matching the earlier per-pane canvas behavior, SIGO-295).
      marker = document.createElement("canvas");
      marker.width = 1;
      marker.height = 1;
      marker.dataset.surfacePane = "";
      Object.assign(marker.style, { display: "block", opacity: "0" });
      target.replaceChildren(marker);
      stopWatchingDpr = watchDevicePixelRatio((dpr) => {
        if (lastLook && lastLook.dpr !== dpr) configure({ ...lastLook, dpr });
      });
      if (lastLook) configure(lastLook);
    },
    configure,
    overlay(state) {
      send((core) => core.pushOverlay(pane, state));
    },
    attachScreen(buffer) {
      screenWords = buffer ? new Int32Array(buffer) : undefined;
      send((core) => core.attachScreen(pane, buffer));
    },
    putKittyImage(image) {
      send((core) => core.putKittyImage(pane, image));
    },
    get appearance() {
      return appliedLook;
    },
    whenRendered(signal) {
      return new Promise<RenderedEvent>((resolve, reject) => {
        if (!options.report) {
          reject(new Error("whenRendered 需要 report: true"));
          return;
        }
        if (signal?.aborted) return reject(signal.reason);
        const waiter = {
          target: sent,
          screen: screenWords ? Atomics.load(screenWords, HEADER.frame) : -1,
          resolve,
          reject,
          detach: () => signal?.removeEventListener("abort", abort),
        };
        function abort() {
          const index = waiters.indexOf(waiter);
          if (index >= 0) waiters.splice(index, 1);
          reject(signal?.reason);
        }
        signal?.addEventListener("abort", abort, { once: true });
        waiters.push(waiter);
        settleWaiters();
      });
    },
    observePresented(observer) {
      const listeners = (observers ??= new Set());
      listeners.add(observer);
      if (listeners.size === 1)
        send(
          (core) =>
            core.observePresented(pane, (frame, read) => {
              for (const listener of listeners) listener(frame, read);
            }),
          false,
        );
      return () => {
        listeners.delete(observer);
        if (!listeners.size) send((core) => core.observePresented(pane, undefined), false);
      };
    },
    noteInput() {
      send((core) => core.noteInput(pane), false);
    },
    readText() {
      if (disposed || failure) return Promise.resolve("");
      const id = nextRead;
      nextRead += 1;
      return new Promise<string>((resolve) => {
        reads.set(id, resolve);
        send((core) => core.readText(pane, id), false);
      });
    },
    dispose() {
      if (disposed) return;
      send((core) => core.closePane(pane));
      disposed = true;
      wiring.unregister();
      stopWatchingDpr?.();
      marker?.remove();
      failure = new Error("渲染器已释放");
      settleWaiters();
      for (const resolve of reads.values()) resolve("");
      reads.clear();
      settle({ kind: "unavailable", reason: "渲染器已释放" });
    },
  };
  return renderer;
}
