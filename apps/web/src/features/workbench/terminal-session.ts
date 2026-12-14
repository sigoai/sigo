// Connection lifecycle for terminal observation Panes: create the viewer connection, open a renderer on the workbench or Peek
// single canvas, attach the terminal to the data channel (ADR-0028, local-vt-link.ts), and handle visibility and font changes.
// Local Computers and relayed remote Computers share the exact same path.
import type { TerminalFileAction } from "@sigo/terminal-view";
import type { ControlHolder, TerminalGrid, TerminalReference } from "@sigo/terminals/contract";
import {
  MAX_TERMINAL_RECORDS_MESSAGE_BYTES,
  TERMINAL_RECORDS_PATH,
} from "@sigo/terminals/contract";
import type { Dispatch, SetStateAction } from "react";

import type { EnvironmentClient } from "../environment/environment-api.ts";
import { RemoteAccessRefused } from "../environment/remote-access.ts";
import { clearWebEnvironment } from "../security/access-scopes.ts";
import type { CanvasStage, StagePosition } from "./canvas-stage.ts";
import { localPresentationAvailable } from "./local-vt/local-channel.ts";
import { observeLocalVt } from "./local-vt/local-vt-link.ts";
import { remoteMountPolicy } from "./local-vt/remote-mounts.ts";
import { registerPaneInputSuspension } from "./pane-requests.ts";
import { sceneTiming } from "./scene-timing.ts";
import {
  TerminalPresentationUnavailable,
  TerminalRendererUnavailable,
  type PeekSessionPolicy,
  type TakeoverNotice,
  type ViewerConnection,
  type ViewStatus,
} from "./terminal-session-types.ts";
import { terminalFontReady } from "./terminal-surface.ts";
import type { AttachTerminalViewport } from "./terminal-viewport.ts";
import { canvasStageFor } from "./use-canvas-stage.ts";
import type { WindowSceneHandoff } from "./window-scene.ts";

export interface TerminalSessionPorts {
  client: EnvironmentClient;
  windowScene: WindowSceneHandoff | undefined;
  reference: TerminalReference;
  fileLinks?: TerminalFileAction | undefined;
  /** Inner screen container (for `[hidden]` checks and view mounting); runtime-owned sessions keep it detached while their Tab is hidden. */
  host(): HTMLDivElement | null;
  /** Hand off to the native scroll viewport once the view is attached (SIGO-195); returns undefined while no shell card is mounted. */
  attachViewport: AttachTerminalViewport;
  /** Outer viewport (size and scroll position); null while a runtime-owned session has no shell card (ADR-0049). */
  viewport(): HTMLDivElement | null;
  /** Canvas stage to draw on; omitted to locate it from the host's DOM ancestors. */
  stage?: CanvasStage | undefined;
  /** Stage position of a runtime-owned pane (registers and predicts its grid without DOM). */
  position?: StagePosition | undefined;
  connection: { current: ViewerConnection | null };
  visible(): boolean;
  preparing(): boolean;
  peek?: PeekSessionPolicy;
  /** Backing core or Machine target is currently lost (SIGO-257/259): pause input and keep the last frame visible. */
  coreLost(): boolean;
  /** Automatic reattach after recovery (SIGO-257): uses takeover arbitration without stealing input control held by another device. */
  recovery: boolean;
  fontSize(): number;
  fontFamily(): string;
  setAttempt: Dispatch<SetStateAction<number>>;
  setStatus(status: ViewStatus): void;
  setGrid(grid: TerminalGrid | undefined): void;
  setError: Dispatch<SetStateAction<string>>;
  setNotice: Dispatch<SetStateAction<TakeoverNotice | undefined>>;
  /** Recovery gate (SIGO-257): true until the new first frame and current control state are ready. */
  setRecoveryGated?: ((gated: boolean) => void) | undefined;
  reportViewers(viewers: readonly ControlHolder[]): void;
  /** Reported whenever a new screen frame is drawn (used by the core-lost banner to show the last frame timestamp). */
  onFrame?: ((at: number) => void) | undefined;
  onConnectionEnd(): void;
}

/** Live session: visibility, loss pause, and font changes are driven by the Pane; disposed on unmount. */
export interface TerminalSession {
  applyVisibility(): void;
  /** Core or Machine target lost: drop focus and uncommitted input (the input layer pauses via `coreLost`). */
  applyCoreLost(): void;
  applyFont(): void;
  /** Ask the terminal program to Redraw the full screen; returns false if this client does not hold control. */
  redraw(): boolean;
  /** Whether Redraw is currently allowed (holding control and visible). */
  canRedraw(): boolean;
  /** The shell card mounted or unmounted this pane's viewport (runtime-owned sessions, ADR-0049): rebind DOM observers and the scroll viewport. */
  viewportChanged(): void;
  dispose(): void;
}

export function startTerminalSession(ports: TerminalSessionPorts): TerminalSession {
  const hostElement = ports.host();
  if (!hostElement || (!ports.position && !ports.viewport()))
    return {
      applyVisibility() {},
      applyCoreLost() {},
      applyFont() {},
      redraw: () => false,
      canRedraw: () => false,
      viewportChanged() {},
      dispose() {},
    };
  const { client, reference, connection } = ports;
  const controller = new AbortController();
  const { signal } = controller;
  const viewer: ViewerConnection = {
    client,
    signal,
    visible: ports.visible(),
    preparing: ports.preparing(),
    visibilityRevision: 0,
    disconnect: endConnection,
  };
  connection.current = viewer;
  let disposed = false;
  let releaseRenderer: (() => void) | undefined;

  /** Invalidate uncommitted input (IME composition, pending pasted image). */
  function discardInput() {
    viewer.cancelClipboard?.();
    viewer.inputRevision = (viewer.inputRevision ?? 0) + 1;
    viewer.terminal?.cancelComposition();
  }
  let inputViewport: HTMLDivElement | null = null;
  let stopInputSuspension: (() => void) | undefined;
  /** Pane input suspension follows the mounted viewport (layout requests pause input while they move focus). */
  function bindInputSuspension() {
    const next = ports.viewport();
    if (next === inputViewport) return;
    stopInputSuspension?.();
    stopInputSuspension = undefined;
    inputViewport = next;
    if (next)
      stopInputSuspension = registerPaneInputSuspension(next, () => {
        viewer.terminal?.cancelComposition();
        viewer.terminal?.blur();
        discardInput();
      });
  }
  bindInputSuspension();
  signal.addEventListener("abort", () => stopInputSuspension?.(), { once: true });
  // Window handoff in progress (switching Computers or pages): drop focus and uncommitted input.
  const windowScene = ports.windowScene;
  let blocked = windowScene?.blocksInput() ?? false;
  const stopWindow = windowScene?.subscribe(() => {
    const next = windowScene.blocksInput();
    if (next && !blocked) {
      viewer.terminal?.cancelComposition();
      viewer.terminal?.blur();
      discardInput();
    }
    blocked = next;
  });
  if (stopWindow) signal.addEventListener("abort", stopWindow, { once: true });

  function endConnection() {
    controller.abort();
    ports.reportViewers([]);
    ports.onConnectionEnd();
  }

  function expireHidden() {
    viewer.reconnectOnShow = true;
  }

  async function observe(element: HTMLDivElement) {
    const fontStarted = performance.now();
    await terminalFontReady();
    sceneTiming(element, "font-ready", fontStarted);
    if (signal.aborted) return;
    if (!localPresentationAvailable()) throw new TerminalPresentationUnavailable();
    const fail = (message: string) => {
      if (signal.aborted) return;
      ports.setError(message);
      ports.setStatus("error");
      endConnection();
      releaseRenderer?.();
    };
    // Draw the Pane onto the single canvas of its workbench or Peek.
    const stage = ports.stage ?? (await canvasStageFor(element));
    if (signal.aborted) return;
    if (!stage) throw new TerminalRendererUnavailable();
    const renderer = stage.surface.createRenderer({
      report: false,
      onEvent(event) {
        if (event.kind === "error") fail(`Terminal renderer error: ${event.message}`);
        if (event.kind === "unavailable") fail(`Terminal renderer unavailable: ${event.reason}`);
      },
    });
    const release = await observeLocalVt(element, renderer, {
      stage,
      ...(ports.position && { position: ports.position }),
      ...(ports.peek && { peek: ports.peek }),
      viewer,
      signal,
      reference,
      async link() {
        const channel = await client.channel();
        const port = channel.open(
          TERMINAL_RECORDS_PATH,
          "interactive-terminal",
          MAX_TERMINAL_RECORDS_MESSAGE_BYTES,
        );
        return { kind: "port", port, remote: client.target.via === "relay" };
      },
      viewport: () => ports.viewport(),
      host: () => ports.host(),
      fontSize: () => ports.fontSize(),
      attachViewport: ports.attachViewport,
      setGrid: (grid) => ports.setGrid(grid),
      setStatus: (status) => ports.setStatus(status),
      setError: (update) => ports.setError(update),
      setNotice: (update) => ports.setNotice(update),
      reportViewers: (viewers) => ports.reportViewers(viewers),
      inputPaused: () => ports.coreLost() || Boolean(ports.peek && blocked),
      recovery: ports.recovery,
      setRecoveryGated: (gated) => ports.setRecoveryGated?.(gated),
      onFrame: (at) => ports.onFrame?.(at),
      expireHidden,
      onDrop: () => ports.onConnectionEnd(),
      fileLinks: ports.fileLinks,
      remote:
        client.target.via === "relay"
          ? {
              policy: remoteMountPolicy(reference.environmentId),
              revoked() {
                if (client.access)
                  void clearWebEnvironment(
                    client.access,
                    new RemoteAccessRefused("device_revoked"),
                  );
              },
            }
          : undefined,
    });
    if (signal.aborted) release();
    else releaseRenderer = release;
  }

  function applyVisibility() {
    if (connection.current !== viewer) return;
    const visible = ports.visible();
    const preparing = ports.preparing();
    if (viewer.visible === visible && !!viewer.preparing === preparing) return;
    viewer.preparing = preparing;
    if (visible && viewer.reconnectOnShow) {
      ports.setStatus("connecting");
      ports.setAttempt((current) => current + 1);
      return;
    }
    if (signal.aborted) return;
    const leaving = viewer.visible && !visible;
    if (leaving) {
      viewer.terminal?.cancelComposition();
      viewer.terminal?.blur();
    }
    if (viewer.visible !== visible) viewer.visibilityRevision += 1;
    viewer.visible = visible;
    if (leaving) discardInput();
    viewer.terminal?.setVisible(visible || preparing);
    viewer.localVt?.visibilityChanged(visible);
    if (!visible) ports.reportViewers([]);
  }

  function applyCoreLost() {
    if (connection.current !== viewer || !ports.coreLost()) return;
    viewer.terminal?.cancelComposition();
    viewer.terminal?.blur();
    discardInput();
  }

  /** Update font family and size in place on the view; the stage reflows cols/rows to the new cell width (layout engine onGrid). */
  function applyFont() {
    if (connection.current !== viewer) return;
    const terminal = viewer.terminal;
    if ((!ports.visible() && !ports.preparing()) || !terminal) return;
    terminal.setAppearance({ fontSize: ports.fontSize(), fontFamily: ports.fontFamily() });
    viewer.localVt?.cellChanged();
  }

  if (client.access?.signal.aborted) dispose();
  else client.access?.signal.addEventListener("abort", dispose, { once: true });

  void observe(hostElement).catch((error: unknown) => {
    if (signal.aborted) return;
    // Renderer or cross-origin isolation unavailable: explain why instead of making it look like the Computer is offline.
    if (
      error instanceof TerminalRendererUnavailable ||
      error instanceof TerminalPresentationUnavailable
    )
      ports.setError(error.message);
    if (!viewer.visible) expireHidden();
    ports.setStatus("error");
    endConnection();
  });

  function dispose() {
    if (disposed) return;
    disposed = true;
    client.access?.signal.removeEventListener("abort", dispose);
    viewer.terminal?.cancelComposition();
    viewer.terminal?.blur();
    controller.abort();
    ports.reportViewers([]);
    ports.peek?.onOwnership(false);
    if (connection.current === viewer) connection.current = null;
    viewer.terminal?.dispose();
    delete viewer.terminal;
    releaseRenderer?.();
    if (!connection.current) hostElement?.replaceChildren();
  }

  function viewportChanged() {
    if (connection.current !== viewer || signal.aborted) return;
    bindInputSuspension();
    viewer.localVt?.viewportChanged();
  }

  return {
    applyVisibility,
    applyCoreLost,
    applyFont,
    redraw: () => viewer.localVt?.redraw() ?? false,
    canRedraw: () => viewer.localVt?.canRedraw() ?? false,
    viewportChanged,
    dispose,
  };
}
