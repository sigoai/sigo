// Terminal display path (ADR-0028, since SIGO-285; sole path since SIGO-295): used by both the local environment and remote environments via Relay.
// - The data channel worker owns the WebSocket directly; raw bytes from core go into wasm libghostty-vt in the parse worker without touching the main thread;
// - The renderer reads the screen SAB written by the parse worker directly (the worker draws whenever the generation changes);
// - The input layer runs on the main thread: keys are encoded by the main-thread libghostty encoder using the current SAB mode and written straight to the data channel;
// - Takeover follows the ADR-0016 revision (SIGO-291): background mounts do not count as gaining attention; only when a pane becomes visible (`viewer.localVt.visibilityChanged(true)`,
//   visible on mount, or window foregrounded) is a single "takeover + RESIZE" sent without waiting for ack; the local screen reflows immediately to the pane size in the channel worker,
//   and subsequent input is queued after that takeover ack (new epoch). Pane resizes or another client taking control do not count as gaining attention, avoiding ping-pong resizing.
// - Presized PTY (SIGO-299, ADR-0016 2026-12-03 revision): for background-mounted terminals in the local environment, after window geometry settles, the stage presizes the PTY
//   per layout (background mount takeover: lease suspended, no input accepted) so programs redraw off-screen; terminals held by other devices are left alone. If size still mismatches on click
//   (reclaimed by another client), stage prepare handles fallback: keep the old screen and switch once the program finishes redrawing at the new size.
// - Scrollback is read page-by-page from the parse worker (ScreenModel); search runs in libghostty inside the parse worker (local-search.ts, SIGO-287).
// SIGO-288: mouse reporting (main-thread libghostty mouse encoder using SAB mode bits), OSC 8 hyperlinks, modifyOtherKeys,
// image paste sent via the data channel to Companion to write to disk and insert path (ADR-0027). Not yet wired: predictive echo.
import type { TerminalRenderer } from "@sigo/terminal-renderer/client";
import type { TerminalFileAction } from "@sigo/terminal-view";
import type { ControlHolder, TerminalGrid, TerminalReference } from "@sigo/terminals/contract";
import type { Dispatch, SetStateAction } from "react";

import type { CanvasStage, StagePosition } from "../canvas-stage.ts";
import type {
  PeekSessionPolicy,
  TakeoverNotice,
  ViewerConnection,
  ViewStatus,
} from "../terminal-session-types.ts";
import { exposeTerminalScreenHooks, registerTerminalScreen } from "../terminal-test-hooks.ts";
import type { AttachTerminalViewport } from "../terminal-viewport.ts";
import { localChannel, type LocalChannel, type RecordLinkSource } from "./local-channel.ts";
import { LocalVtAttention } from "./local-vt-attention.ts";
import { LocalVtInput } from "./local-vt-input.ts";
import { LocalVtStream } from "./local-vt-stream.ts";
import type { RemoteMountPolicy } from "./remote-mounts.ts";

export interface LocalVtPorts {
  /** Single-canvas stage in the main area (SIGO-286): pane position and grid come from its layout engine. */
  readonly stage?: CanvasStage | undefined;
  /** Stage position of a runtime-owned pane (ADR-0049): registers and predicts its grid without a mounted viewport. */
  readonly position?: StagePosition | undefined;
  readonly viewer: ViewerConnection;
  readonly peek?: PeekSessionPolicy;
  readonly signal: AbortSignal;
  readonly reference: TerminalReference;
  readonly fileLinks?: TerminalFileAction | undefined;
  readonly viewport: () => HTMLDivElement | null;
  readonly host: () => HTMLDivElement | null;
  readonly fontSize: () => number;
  readonly attachViewport: AttachTerminalViewport;
  readonly setGrid: (grid: TerminalGrid | undefined) => void;
  readonly setStatus: (status: ViewStatus) => void;
  readonly setError: Dispatch<SetStateAction<string>>;
  readonly setNotice: Dispatch<SetStateAction<TakeoverNotice | undefined>>;
  readonly reportViewers: (viewers: readonly ControlHolder[]) => void;
  /** Backing core or machine target disconnected (SIGO-257/259): input paused, last frame retained. */
  readonly inputPaused?: (() => boolean) | undefined;
  /** Auto-reattach after disconnect recovery (SIGO-257): initial takeover follows takeover arbitration and yields if another device holds control. */
  readonly recovery?: boolean | undefined;
  /** Recovery gate: true until both the new first frame and current input ownership are ready. */
  readonly setRecoveryGated?: ((gated: boolean) => void) | undefined;
  /** Reported whenever a new frame is painted. */
  readonly onFrame?: ((at: number) => void) | undefined;
  readonly expireHidden: () => void;
  /**
   * Remote environment via Relay (SIGO-293): streams mount/unmount per policy (all in current Space, 8 most recently viewed, 2 MB/s per environment),
   * auto-remounts on drop, and clears screen on revocation; omitted for the local environment (always mounted).
   */
  readonly remote?: RemoteVtPorts | undefined;
}

export interface RemoteVtPorts {
  readonly policy: RemoteMountPolicy;
  /** Transport material for this environment (called once per channel open). */
  readonly link: RecordLinkSource;
  /** Transport dropped (not revoked): retain screen for auto-remount while prompting workbench to re-fetch this environment and show the offline banner if unreachable. */
  readonly dropped: () => void;
  readonly revoked?: () => void;
}

/** Start observing: mount the data channel and attach the view once screen and size arrive. Returns a callback to dispose the renderer. */
export async function observeLocalVt(
  element: HTMLDivElement,
  renderer: TerminalRenderer,
  ports: LocalVtPorts,
): Promise<() => void> {
  exposeTerminalScreenHooks();
  const channel = await localChannel();
  if (ports.signal.aborted) return () => renderer.dispose();
  if (ports.remote) routeRemote(channel, ports.reference.environmentId, ports.remote.link);
  const stream = new LocalVtStream({ element, renderer, channel, ports });
  const attention = new LocalVtAttention({
    ...ports,
    inputOnly: Boolean(ports.peek),
    onOwnership: ports.peek?.onOwnership,
    mount: () => stream.mount,
    pty: () => stream.pty,
    drawn: () => stream.drawn,
    reportReady: () => stream.reportReady(),
  });
  registerTerminalScreen(
    element,
    () => stream.model,
    () => attention.ownsInput(),
  );
  const input = new LocalVtInput({
    element,
    channel,
    viewer: ports.viewer,
    attention,
    mount: () => stream.mount,
    model: () => stream.model,
    setError: ports.setError,
    paused: () => ports.inputPaused?.() ?? false,
    local: !ports.remote,
  });
  stream.connect(attention, input);
  const attentionListener = listenForAttention(ports, attention);
  ports.viewer.localVt = {
    pasteImage: input.pasteImage,
    bindFileUpload: input.bindFileUpload,
    controlSnapshot: () => attention.controlSnapshot(),
    captureMount() {
      const mount = stream.mount;
      return () => mount !== undefined && mount === stream.mount;
    },
    guardedPaste: input.guardedPaste,
    visibilityChanged(visible) {
      if (!visible) attention.hidden();
      stream.lease?.setVisible(visible);
      stream.mount?.setVisible(stream.drawing());
      stream.drawingChanged();
      // Pane becoming visible counts as gaining attention: take control at this pane's size (without waiting for ack).
      if (visible) attention.claim(true);
    },
    viewportChanged() {
      attentionListener.rebind();
      stream.viewportChanged();
      // A newly mounted viewport may complete a held attention claim.
      attention.resized();
    },
    cellChanged() {
      // Pane size did not change, so ResizeObserver will not fire: stage relayouts with the new cell size (followLayout provides grid), or the terminal re-measures its viewport if the stage is unavailable.
      if (ports.stage) ports.stage.relayout();
      else attention.resized();
    },
    canRedraw: () => attention.canRedraw(),
    redraw: () => attention.redraw(),
  };
  ports.signal.addEventListener(
    "abort",
    () => {
      attentionListener.stop();
      attention.dispose();
      input.settlePastes();
      stream.dispose();
      delete ports.viewer.localVt;
    },
    { once: true },
  );
  stream.start();
  return () => stream.release();
}

/** Match size to pane and monitor attention: resize PTY when holding control; take control on attention (window foregrounded, page visible). */
function listenForAttention(
  ports: LocalVtPorts,
  attention: LocalVtAttention,
): { rebind(): void; stop(): void } {
  const resizeObserver = new ResizeObserver(() => attention.resized());
  let observed = ports.viewport();
  if (observed) resizeObserver.observe(observed);
  const onAttention = () => attention.claim(true);
  const onVisibility = () => {
    if (document.visibilityState === "visible") attention.claim(true);
  };
  window.addEventListener("focus", onAttention);
  document.addEventListener("visibilitychange", onVisibility);
  return {
    rebind() {
      const next = ports.viewport();
      if (next === observed) return;
      if (observed) resizeObserver.unobserve(observed);
      observed = next;
      if (next) resizeObserver.observe(next);
    },
    stop() {
      resizeObserver.disconnect();
      window.removeEventListener("focus", onAttention);
      document.removeEventListener("visibilitychange", onVisibility);
    },
  };
}

/** Register transport source for a remote environment (once per environment). */
const routedComputers = new WeakMap<LocalChannel, Set<string>>();
function routeRemote(channel: LocalChannel, environmentId: string, link: RecordLinkSource) {
  let routed = routedComputers.get(channel);
  if (!routed) {
    routed = new Set();
    routedComputers.set(channel, routed);
  }
  if (routed.has(environmentId)) return;
  routed.add(environmentId);
  channel.route(environmentId, link);
}
