// Pane renderer on the shared surface (surface.ts): has no canvas of its own; appearance, overlay, and screen SAB
// are passed to the renderer module with its pane ID.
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
import type { RendererBackend } from "./contract.ts";
import { watchDevicePixelRatio } from "./dpr.ts";

/** Placeholder before `status` resolves. */
function ignoreStatus(_status: TerminalRendererStatus) {}

export interface SurfacePaneWiring {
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
export function openSurfacePane(wiring: SurfacePaneWiring): TerminalRenderer {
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
