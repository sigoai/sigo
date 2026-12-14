// Stream mounting and view lifecycle for a local terminal pane (ADR-0028): attach to the data channel, mount the terminal view and register
// with the stage once screen SAB and local grid arrive; frames follow the SAB frame by frame. Remote environments via Relay mount/unmount per
// policy (SIGO-293): retain the old screen on disconnect and remount with backoff, swapping in the new screen only once the first frame arrives;
// terminate immediately and clear the screen on revocation. Mount events are routed to takeover (LocalVtAttention) and input (LocalVtInput).
import type { TerminalRenderer } from "@sigo/terminal-renderer/client";
import {
  measureCell,
  mountTerminalView,
  type TerminalFileLink,
  type TerminalView,
} from "@sigo/terminal-view";
import { HEADER } from "@sigo/terminal-vt/screen";
import { reconnectInputNotice } from "@sigo/terminals/client";
import type { TerminalGrid } from "@sigo/terminals/contract";

import { isDevHudEnabled, latencyTracer } from "../../dev-hud/dev-hud-runtime.ts";
import { currentTerminalLook } from "../../settings/terminal-appearance.ts";
import { paneGridFor } from "../pane-layout.ts";
import { isForwardedHostKey, terminalKeyPolicy } from "../shortcuts.ts";
import { terminalClipboardWrite } from "../terminal-clipboard.ts";
import { cardSurface } from "../terminal-session-types.ts";
import { countViewRefresh } from "../terminal-test-hooks.ts";
import type { AttachTerminalViewport } from "../terminal-viewport.ts";
import { LatencyPresentation } from "./latency-presentation.ts";
import {
  LocalQueryFailed,
  type LocalChannel,
  type LocalMount,
  type LocalMountEvent,
} from "./local-channel.ts";
import { localSearchHost } from "./local-search.ts";
import type { LocalVtAttention } from "./local-vt-attention.ts";
import type { LocalVtInput } from "./local-vt-input.ts";
import type { LocalVtPorts } from "./local-vt-link.ts";
import { remoteMountKey, type RemoteMountLease } from "./remote-mounts.ts";
import { ScreenModel } from "./screen-model.ts";
import { StreamMountPolicy } from "./stream-mount-policy.ts";

/** Timeout for restoring scrollback reading position after reflow while waiting for history pages at the new width; keeps browser position afterward. */
const REFLOW_RESTORE_MS = 2000;
/** Upper bound on one frame-counter wait, so a wait on a replaced SAB cannot hang. */
const FRAME_WAIT_TIMEOUT_MS = 5000;

type WaitAsync = (
  view: Int32Array,
  index: number,
  value: number,
  timeout: number,
) => { async: boolean; value: Promise<string> | string };

type StreamEvent = Extract<LocalMountEvent, { t: "screen" | "ready" | "unmounted" | "end" }>;

export interface StreamParts {
  readonly element: HTMLDivElement;
  readonly renderer: TerminalRenderer;
  readonly channel: LocalChannel;
  readonly ports: LocalVtPorts;
}

export class LocalVtStream {
  readonly #parts: StreamParts;
  readonly #latency: LatencyPresentation | undefined;
  #attention!: LocalVtAttention;
  #input!: LocalVtInput;
  /** Terminal key in the mount policy. */
  readonly #address: string;
  #lease: RemoteMountLease | undefined;
  #mount: LocalMount | undefined;
  #mountAbort: AbortController | undefined;
  #model: ScreenModel | undefined;
  /** PTY size reported by core (header grid). */
  #pty: TerminalGrid | undefined;
  /** Local screen grid (set by channel worker: set locally on takeover or resize, follows PTY when held by others). */
  #drawn: TerminalGrid | undefined;
  /** New screen after remount: hold off swapping in until first frame arrives (ready), keeping old screen in main area (SIGO-293). */
  #heldScreen: SharedArrayBuffer | undefined;
  /** First screen for this mount has arrived (ready may precede view mount). */
  #firstScreen = false;
  #firstScreenWaiters: (() => void)[] = [];
  #reconnecting = false;
  #retryTimer: ReturnType<typeof setTimeout> | undefined;
  /** Mount decisions (lease, attach, retained screens, Presize, unmount and end handling, backoff), taken DOM-free. */
  readonly #policy: StreamMountPolicy;
  #released = false;
  #finished = false;
  /** Scheduled follow frame (0 when none). */
  #frame = 0;
  /** Follow loop runs (view mounted); wakes before mount or after stop are ignored. */
  #following = false;
  /** Int32 view of the current screen SAB, used to wait on its frame counter. */
  #words: Int32Array | undefined;
  /** Outstanding frame-counter wait; a settled wait that is no longer current is ignored. */
  #waiting: { words: Int32Array; seen: number } | undefined;
  /** Restore scrollback reading position after reflow (wait for history pages at new width): returns true when done; drops on timeout. */
  #restoreReflow: { run: () => boolean; until: number } | undefined;
  #detachViewport: ReturnType<AttachTerminalViewport> | undefined;
  #leaveStage: (() => void) | undefined;
  /** Device-pixel cell size last sent to this mount's local VT (SIGO-304); reset per mount. */
  #cellSent: { width: number; height: number } | undefined;

  constructor(parts: StreamParts) {
    this.#parts = parts;
    if (isDevHudEnabled())
      this.#latency = new LatencyPresentation(parts.renderer, parts.ports.signal);
    const { reference } = parts.ports;
    this.#address = remoteMountKey(reference.coreId, reference.address);
    this.#policy = new StreamMountPolicy({
      remote: Boolean(parts.ports.remote),
      peek: Boolean(parts.ports.peek),
    });
  }

  /** Connect takeover and input (circular references wired once after construction). */
  connect(attention: LocalVtAttention, input: LocalVtInput): void {
    this.#attention = attention;
    this.#input = input;
  }

  get mount(): LocalMount | undefined {
    return this.#mount;
  }
  get model(): ScreenModel | undefined {
    return this.#model;
  }
  get pty(): TerminalGrid | undefined {
    return this.#pty;
  }
  get drawn(): TerminalGrid | undefined {
    return this.#drawn;
  }
  get lease(): RemoteMountLease | undefined {
    return this.#lease;
  }

  /** Visible in foreground or preparing in a scene slot: both need frames received and painted. */
  drawing(): boolean {
    const { viewer } = this.#parts.ports;
    return viewer.visible || !!viewer.preparing;
  }

  /**
   * Visibility or preparation changed (ADR-0049 decision 6): a pane that is not drawn keeps no frame-counter wait and schedules no
   * follow frame, so background output costs the main thread nothing; drawing again catches the view up on the next frame.
   */
  drawingChanged(): void {
    if (this.drawing()) {
      this.#wake();
      return;
    }
    cancelAnimationFrame(this.#frame);
    this.#frame = 0;
    this.#waiting = undefined;
  }

  /** Local environment mounts unconditionally; remote environments follow mount policy (currently viewed, current Space, recent). */
  start(): void {
    // Lease only once takeover is wired: the policy prepares a pane leased while a switch already waits on its terminal.
    const plan = this.#policy.lease(this.#parts.ports.viewer.visible);
    this.#lease =
      plan &&
      this.#parts.ports.remote?.policy.lease(
        this.#address,
        (mounted) => (mounted ? this.attach() : this.detach()),
        plan.prepare ? () => this.#attention.prepare() : undefined,
      );
    if (plan?.visible) this.#lease?.setVisible(true);
    if (this.#policy.attachOnStart({ leaseMounted: this.#lease?.mounted, drawing: this.drawing() }))
      this.attach();
  }

  attach(): void {
    if (this.#mount || this.#finished || this.#parts.ports.signal.aborted) return;
    clearTimeout(this.#retryTimer);
    this.#retryTimer = undefined;
    this.#firstScreen = false;
    this.#firstScreenWaiters = [];
    this.#cellSent = undefined;
    const { position, stage } = this.#parts.ports;
    const viewport = this.#parts.ports.viewport();
    const at = position ?? viewport;
    const initialGrid = this.#initialPeekGrid(viewport);
    const sizeHint = initialGrid ?? (at ? stage?.predictGrid(at) : undefined);
    const attached: LocalMount = this.#parts.channel.mount(
      this.#parts.ports.reference,
      this.drawing(),
      (event) => {
        if (this.#mount === attached) this.#route(event);
      },
      {
        retainScreen: this.#retainsScreen(),
        trackOutputCwd: Boolean(this.#parts.ports.fileLinks),
        retainFinalScreen: this.#policy.retainsFinalScreen,
        ...(sizeHint && { sizeHint }),
        ...(initialGrid && { initialGrid }),
        // Only panes the stage will presize may defer their first capture: Presize (or its no-op) ends the deferral. A hidden
        // workbench layer pauses presizing, so its panes capture at once (SIGO-524 follow-up M1).
        ...(this.#policy.presizes && stage?.presizing && { deferCapture: true }),
      },
    );
    this.#mount = attached;
    this.#mountAbort = new AbortController();
    // New mount needs the current cell size (#syncCell runs in the follow pass).
    this.#wake();
  }

  #initialPeekGrid(viewport: HTMLElement | null): TerminalGrid | undefined {
    const { ports } = this.#parts;
    if (!ports.peek || ports.peek.takeControlOnOpen || !this.drawing() || !viewport) return;
    const { clientWidth: width, clientHeight: height } = viewport;
    if (!width || !height) return;
    return paneGridFor(
      { width, height },
      measureCell(currentTerminalLook().fontFamily, ports.fontSize()),
    );
  }

  /** Detach stream (unmounted by policy or disconnected on remote environment): retain last frame and clear takeover state. */
  detach(): void {
    this.#parts.ports.viewport()?.removeAttribute("data-update-frame-ready");
    const current = this.#mount;
    this.#mount = undefined;
    this.#mountAbort?.abort();
    this.#mountAbort = undefined;
    this.#firstScreen = false;
    for (const notify of this.#firstScreenWaiters.splice(0)) notify();
    this.#heldScreen = undefined;
    this.#latency?.reset();
    this.#attention.reset();
    this.#parts.ports.remote?.policy.screenReady(this.#address, false);
    current?.dispose();
  }

  get reconnecting(): boolean {
    return this.#reconnecting && this.#mount !== undefined;
  }

  /** First screen arrived and (when preparing) PTY matches pane size: tell mount policy it is ready to switch. */
  reportReady(): void {
    if (!this.#firstScreen || !this.#parts.ports.viewer.terminal) return;
    // The restored window can reveal an observed screen even when another pane owns its PTY grid.
    this.#parts.ports.viewport()?.setAttribute("data-update-frame-ready", "");
    if (!this.#attention.settlePrepared()) return;
    if (this.#reconnecting) {
      this.#reconnecting = false;
      const { ports } = this.#parts;
      const view = ports.viewer.terminal;
      if (this.#drawn) view?.resize(this.#drawn.cols, this.#drawn.rows);
      view?.refresh();
      ports.viewer.painted = true;
      ports.setStatus("viewing");
      this.#attention.claim("passive");
    }
    this.#parts.ports.remote?.policy.screenReady(this.#address, true);
    this.#parts.ports.peek?.onReady();
  }

  /** Dispose renderer (once). */
  release(): void {
    if (this.#released) return;
    this.#released = true;
    this.#parts.renderer.dispose();
  }

  /** Pane unmounted: stop frame loop, leave stage, and detach stream. */
  dispose(): void {
    this.#stopFollowing();
    this.#leaveStage?.();
    this.#detachViewport?.dispose();
    clearTimeout(this.#retryTimer);
    this.detach();
    this.#lease?.release();
  }

  /**
   * The shell mounted or unmounted this pane's viewport (runtime-owned session, ADR-0049): the view keeps running detached while hidden;
   * a mounted viewport gets the native scroll viewport, card surface, and stage measurement again in the same task.
   */
  viewportChanged(): void {
    const { ports } = this.#parts;
    const view = ports.viewer.terminal;
    const model = this.#model;
    const container = ports.viewport();
    if (ports.position)
      ports.stage?.setPaneViewport(ports.position.tab, ports.position.pane, container ?? undefined);
    if (!view || !model) return;
    this.#detachViewport?.dispose();
    this.#detachViewport = undefined;
    if (!container) return;
    this.#applySurface(view);
    this.#bindViewport(view, model)?.reveal();
  }

  /** Stage switched pane to foreground in place: lay out viewport synchronously and jump to latest. */
  reveal(): void {
    this.#detachViewport?.reveal();
  }

  #route(event: LocalMountEvent) {
    if (this.#parts.ports.signal.aborted) return;
    switch (event.t) {
      case "screen":
      case "ready":
      case "unmounted":
      case "end":
        return this.#stream(event);
      case "control":
        this.#attention.control(event);
        if (this.#parts.ports.peek && !this.#parts.ports.peek.takeControlOnOpen)
          this.#detachViewport?.commitGrid(false);
        return;
      case "retake":
        return this.#attention.retake();
      case "redrawn":
        return this.#attention.cancelRedraws();
      case "winch":
        return this.#attention.programRedraws(event.redraws);
      case "size":
        this.#pty = { cols: event.cols, rows: event.rows };
        this.#attention.ptySized(this.#pty);
        return this.#parts.ports.setGrid(this.#pty);
      case "grid": {
        const restore = this.#detachViewport?.rememberReflow(event.cols);
        if (restore) {
          this.#restoreReflow = { run: restore, until: performance.now() + REFLOW_RESTORE_MS };
          this.#wake();
        }
        this.#drawn = { cols: event.cols, rows: event.rows };
        if (!this.#reconnecting) this.#parts.ports.viewer.terminal?.resize(event.cols, event.rows);
        // Local client determines grid (holds control or takeover sent): screen is laid out for this pane, no "full screen" zoom needed, restore base font size.
        const ownsGrid = this.#attention.ownsGrid();
        if (ownsGrid || this.#parts.ports.peek) this.#detachViewport?.commitGrid(ownsGrid);
        return this.#mountWhenReady();
      }
      case "traceSent":
        return latencyTracer().mark(event.trace, "send", event.at - performance.timeOrigin);
      case "traceReceipt":
        return latencyTracer().settleCore(
          event.trace,
          event.at === undefined ? undefined : event.at - performance.timeOrigin,
        );
      case "traceDropped":
        return latencyTracer().abandon(event.trace);
      case "traceEcho":
        return latencyTracer().mark(event.trace, "echo", event.at - performance.timeOrigin);
      case "tracedFrame":
        if (!this.#heldScreen) this.#latency?.published(event.frame, event.traces);
        return;
      case "recovering":
        this.#input.settlePastes();
        this.#attention.reset();
        this.#attention.beginRecovery();
        this.#reconnecting = true;
        this.#parts.ports.onDrop();
        return;
      case "reconnectInput":
        return this.#parts.ports.setError(reconnectInputNotice[event.reason]);
      case "unsent":
        return this.#parts.ports.setError("Input was not sent.");
      case "unknown":
        return this.#parts.ports.setError("Input outcome unknown. Check the terminal first.");
      case "guardedInput":
        return this.#input.guardedSettled(event.guardedId, event.result);
      case "fileUploaded":
        return this.#input.fileUploaded(event.pasteId, event.status);
      case "paste":
        return this.#input.pasted(event.pasteId, event.result);
      case "clipboard":
        return this.#clipboard(event.text);
      case "kittyImage": {
        const { t: _t, mountId: _mountId, ...image } = event;
        return this.#parts.renderer.putKittyImage(image);
      }
    }
  }

  #stream(event: StreamEvent) {
    switch (event.t) {
      case "screen":
        // Remote terminal remounting (disconnect recovery or policy remount): keep old screen if already shown and swap once first frame arrives (avoids blank flash or partial frame).
        if (this.#retainsScreen()) this.#heldScreen = event.buffer;
        else this.#showScreen(event.buffer);
        return this.#mountWhenReady();
      case "ready":
        this.#policy.firstScreen();
        this.#firstScreen = true;
        for (const notify of this.#firstScreenWaiters.splice(0)) notify();
        if (this.#heldScreen) {
          this.#showScreen(this.#heldScreen);
          this.#heldScreen = undefined;
          this.#parts.ports.viewer.terminal?.refresh();
        }
        return this.reportReady();
      case "unmounted":
        return this.#unmounted(event.reason);
      case "end":
        return this.#ended(event.reason);
    }
  }

  #unmounted(reason: Extract<LocalMountEvent, { t: "unmounted" }>["reason"]) {
    const { ports } = this.#parts;
    this.#input.settlePastes();
    this.#attention.cancelRedraws();
    const plan = this.#policy.unmounted(reason, ports.viewer.visible);
    if (plan.kind === "remount-later") return this.#reconnectLater();
    if (plan.kind === "finish-peek" && ports.peek) {
      this.#finished = true;
      if (this.#heldScreen) this.#showScreen(this.#heldScreen);
      this.#mountWhenReady();
      const view = ports.viewer.terminal;
      const model = this.#model;
      model?.sync();
      const retained = Boolean(view && model && model.screenStamp().frame > 0);
      if (retained && view) {
        this.detach();
        this.#lease?.release();
        this.#lease = undefined;
        this.#stopFollowing();
        view.cancelComposition();
        view.setInputEnabled(false);
        this.#detachViewport?.reveal();
        view.refresh();
      }
      ports.peek.onEnd(retained);
      ports.setStatus("unavailable");
      if (!retained) ports.viewer.disconnect();
      return;
    }
    if (plan.kind !== "close") return;
    if (plan.expireHidden) ports.expireHidden();
    ports.setStatus(plan.status);
    ports.viewer.disconnect();
  }

  #ended(reason: string) {
    const { ports } = this.#parts;
    this.#input.settlePastes();
    const plan = this.#policy.ended(reason, ports.viewer.visible);
    if (plan.kind === "clear") {
      // An ended session clears its screen and needs an explicit retry with the new session.
      // Loss of device trust retires the Environment instead.
      this.#clearScreen();
      ports.setStatus(plan.revoked ? "closed" : "error");
      if (plan.revoked) ports.remote?.revoked?.();
      ports.viewer.disconnect();
      return;
    }
    if (plan.kind === "remount-later") return this.#reconnectLater();
    if (plan.expireHidden) ports.expireHidden();
    ports.setStatus("closed");
    ports.viewer.disconnect();
  }

  /** Remount in place, keeping the last painted screen until the new mount has a frame. */
  #reconnectLater() {
    const { ports } = this.#parts;
    this.detach();
    if (ports.signal.aborted || this.#retryTimer !== undefined) return;
    if (!this.#reconnecting) {
      this.#reconnecting = true;
      this.#attention.beginRecovery();
      ports.setStatus("closed");
      ports.reportViewers([]);
      ports.onDrop();
    }
    this.#retryTimer = setTimeout(() => {
      this.#retryTimer = undefined;
      if (!this.#lease || this.#lease.mounted) this.attach();
    }, this.#policy.nextRetryDelay());
  }

  /** Retry an interrupted mount without disposing its displayed frame. */
  retry(): boolean {
    if (this.#released || !this.#reconnecting || this.#parts.ports.signal.aborted) return false;
    if (this.#mount) this.detach();
    this.attach();
    return true;
  }

  /** A remounting pane keeps its shown screen until the new mount's first frame arrives. */
  #retainsScreen(): boolean {
    return this.#policy.retainsScreen({
      screen: Boolean(this.#model),
      view: Boolean(this.#parts.ports.viewer.terminal),
      reconnecting: this.#reconnecting,
    });
  }

  /** Revocation: terminate immediately and clear the screen (leave no terminal content from this environment). */
  #clearScreen() {
    this.detach();
    this.#leaveStage?.();
    this.#leaveStage = undefined;
    this.#stopFollowing();
    const { viewer } = this.#parts.ports;
    viewer.terminal?.dispose();
    delete viewer.terminal;
    this.#model = undefined;
    this.release();
  }

  #clipboard(text: string) {
    const { viewer, host } = this.#parts.ports;
    const allowed = terminalClipboardWrite(text, {
      paneFocused: viewer.terminal?.hasFocus() ?? false,
      windowFocused: document.hasFocus(),
      visible: viewer.visible && !host()?.closest("[hidden]"),
    });
    // Ignore clipboard write failure (browser denied permission) silently: the program receives no ack anyway.
    if (allowed !== undefined) void navigator.clipboard?.writeText(allowed).catch(() => undefined);
  }

  #showScreen(buffer: SharedArrayBuffer) {
    this.#latency?.reset();
    this.#words = new Int32Array(buffer);
    if (this.#model) this.#model.replace(buffer);
    else
      this.#model = new ScreenModel(
        buffer,
        (start, count) =>
          this.#mount ? this.#mount.history(start, count) : Promise.reject(new LocalQueryFailed()),
        this.#wake,
      );
    this.#parts.renderer.attachScreen(buffer);
    this.#wake();
  }

  /** Keep the local VT's cell size equal to the renderer's device-pixel cell, so kitty images size and place like the text (SIGO-304). */
  #syncCell() {
    const look = this.#parts.renderer.appearance;
    const mount = this.#mount;
    if (!look || !mount) return;
    const width = Math.round(look.cellWidth * look.dpr);
    const height = Math.round(look.cellHeight * look.dpr);
    if (this.#cellSent?.width === width && this.#cellSent.height === height) return;
    this.#cellSent = { width, height };
    mount.setCellSize(width, height);
  }

  /** Start following once the view is mounted. */
  #startFollowing() {
    this.#following = true;
    this.#follow();
  }

  /** Stop following: cancel the scheduled frame and drop any outstanding frame wait. */
  #stopFollowing() {
    this.#following = false;
    cancelAnimationFrame(this.#frame);
    this.#frame = 0;
    this.#waiting = undefined;
  }

  /** Schedule one follow pass on the next animation frame (coalesces repeated wakes within a frame); never for a pane that is not drawn. */
  #wake = () => {
    if (!this.#following || this.#frame || this.#parts.ports.signal.aborted || !this.drawing())
      return;
    this.#frame = requestAnimationFrame(this.#follow);
  };

  /**
   * One follow pass: refresh the view when the SAB or history changed. Keeps scheduling frames only while work is
   * pending (unread frame, reflow restore); otherwise sleeps on the SAB frame counter so an idle pane costs no frames.
   */
  #follow = () => {
    this.#frame = 0;
    if (!this.#following || this.#parts.ports.signal.aborted || !this.drawing()) return;
    this.#syncCell();
    const model = this.#model;
    if (model?.sync()) {
      this.#parts.ports.viewer.terminal?.refresh();
      countViewRefresh(this.#parts.ports.reference.address);
      this.#parts.ports.onFrame?.(Date.now());
      this.#detachViewport?.historySynced();
      const restore = this.#restoreReflow;
      if (restore && (restore.run() || performance.now() > restore.until))
        this.#restoreReflow = undefined;
    }
    const words = this.#words;
    const seen = words ? Atomics.load(words, HEADER.frame) : undefined;
    // Unread frame (writer was mid-publish during sync) or reflow restore still waiting for history pages: keep following.
    if (this.#restoreReflow || (model && seen !== undefined && seen !== model.screenStamp().frame))
      return this.#wake();
    if (words && seen !== undefined) this.#awaitFrame(words, seen);
  };

  /** Sleep until the writer publishes a frame after `seen` (it calls `Atomics.notify` on the frame counter). */
  #awaitFrame(words: Int32Array, seen: number) {
    const waitAsync = (Atomics as unknown as { waitAsync?: WaitAsync }).waitAsync;
    // No waitAsync: fall back to per-frame polling.
    if (!waitAsync) return this.#wake();
    const current = this.#waiting;
    if (current?.words === words && current.seen === seen) return;
    const waiting = { words, seen };
    this.#waiting = waiting;
    // With timeout: a wait on a replaced SAB does not hang forever. A wait that times out without a new frame re-arms silently
    // instead of scheduling an animation frame (idle panes cost no frames).
    const result = waitAsync(words, HEADER.frame, seen, FRAME_WAIT_TIMEOUT_MS);
    const settled = (outcome: string) => {
      if (this.#waiting !== waiting) return;
      this.#waiting = undefined;
      if (
        outcome === "timed-out" &&
        Atomics.load(words, HEADER.frame) === seen &&
        this.#words === words
      )
        return this.#awaitFrame(words, seen);
      this.#wake();
    };
    if (result.async && typeof result.value !== "string") void result.value.then(settled);
    else settled(typeof result.value === "string" ? result.value : "ok");
  }

  #mountWhenReady() {
    const { ports, renderer } = this.#parts;
    const { viewer } = ports;
    if (viewer.terminal || !this.#model || !this.#drawn) return;
    const view = this.#mountView(this.#model, this.#drawn);
    viewer.terminal = view;
    viewer.painted = !this.#reconnecting || this.#firstScreen;
    if (!this.#reconnecting) ports.setStatus("viewing");
    const container = ports.viewport();
    const attention = this.#attention;
    if (ports.stage && (container || ports.position))
      this.#leaveStage = ports.stage.registerPane({
        renderer,
        viewport: container ?? undefined,
        position: ports.position,
        cell: () => view.cellSize,
        ...(ports.peek &&
          !ports.peek.takeControlOnOpen && {
            screenScale: () => this.#detachViewport?.screenScale() ?? 1,
          }),
        onGrid: (grid) => attention.followLayout(grid),
        onPresented: (shown) => {
          if (attention.presentedChanged(shown)) this.reveal();
        },
        // Remote environments mount/unmount per policy and wait for first screen on click (SIGO-293); skip presize.
        ...(this.#policy.presizes && {
          presize: (grid: TerminalGrid) => attention.presize(grid),
          prepare: (signal: AbortSignal, focused: boolean) =>
            attention.prepareRedraw(signal, focused),
        }),
      });
    this.#startFollowing();
    // Clicked before mounting (waiting for first screen): followLayout takes control once layout engine provides the grid.
    this.reportReady();
    // Mounting is passive (fills only a vacant terminal at this size); focus that landed on the pane earlier is held as user attention.
    // Scratch (`takeControlOnOpen`) counts summoning itself as user attention so it immediately claims the grid even if another device held it.
    attention.claim(ports.peek?.takeControlOnOpen ? "user" : "passive");
  }

  /** Terminal default background follows the mounted card surface. */
  #applySurface(view: TerminalView) {
    const container = this.#parts.ports.viewport();
    if (!container) return;
    container.style.setProperty("--surface-terminal", currentTerminalLook().theme.background ?? "");
    const surface = cardSurface(container);
    if (surface) {
      view.setSurface(surface);
      container.style.setProperty("--surface-terminal", surface);
    }
  }

  /** Hand the view to the mounted native scroll viewport (none while a runtime-owned pane's Tab is hidden). */
  #bindViewport(view: TerminalView, screen: ScreenModel) {
    const { ports } = this.#parts;
    if (!ports.viewport()) return undefined;
    const attached = ports.attachViewport(view, screen, () =>
      ports.peek ? this.#attention.ownsInput() : this.#attention.ownsGrid(),
    );
    this.#detachViewport = attached;
    return attached;
  }

  async #terminalFile(
    action: "check" | "open",
    link: TerminalFileLink,
    callerSignal?: AbortSignal,
  ): Promise<boolean> {
    const { ports } = this.#parts;
    const mount = this.#mount;
    const mountSignal = this.#mountAbort?.signal;
    if (
      !ports.fileLinks ||
      !mount ||
      !mountSignal ||
      !ports.viewer.visible ||
      ports.signal.aborted ||
      ports.inputPaused?.()
    )
      return false;
    const signals = [ports.signal, mountSignal, ...(callerSignal ? [callerSignal] : [])];
    const combined = AbortSignal.any(signals);
    if (!this.#firstScreen) {
      await new Promise<void>((resolve) => {
        if (this.#firstScreen || combined.aborted) {
          resolve();
          return;
        }
        const finish = () => {
          combined.removeEventListener("abort", finish);
          resolve();
        };
        combined.addEventListener("abort", finish, { once: true });
        this.#firstScreenWaiters.push(finish);
      });
      if (
        combined.aborted ||
        !this.#firstScreen ||
        mount !== this.#mount ||
        !ports.viewer.visible
      ) {
        return false;
      }
    }
    const allowed = await ports.fileLinks(action, link, combined);
    return allowed && !combined.aborted && mount === this.#mount && ports.viewer.visible;
  }

  #mountView(screen: ScreenModel, size: TerminalGrid): TerminalView {
    const { ports, element, renderer } = this.#parts;
    const { look, theme, fontFamily } = currentTerminalLook();
    const search = (needle: string, options: Parameters<LocalMount["search"]>[1]) =>
      this.#mount ? this.#mount.search(needle, options) : Promise.reject(new LocalQueryFailed());
    const view = mountTerminalView(element, {
      ...size,
      appearance: { fontSize: ports.fontSize(), fontFamily, theme },
      label: "Terminal input",
      inputTabIndex: -1,
      fileLinks:
        ports.fileLinks && ((action, link, signal) => this.#terminalFile(action, link, signal)),
      allowHostKey: isForwardedHostKey,
      ...terminalKeyPolicy,
      externalScroll: true,
      ...(ports.peek && {
        screenClick: {
          pending: () => !this.#attention.ownsInput(),
          activate: this.#input.screenClick,
        },
      }),
      model: screen,
      // Appearance changes (font, DPR) change the device-pixel cell without a SAB frame: resend the cell size right away.
      renderer: {
        attach: (container) => renderer.attach(container),
        configure: (look) => {
          renderer.configure(look);
          this.#syncCell();
        },
        overlay: (state) => renderer.overlay(state),
      },
      host: localSearchHost({ search }, () => this.#model),
    });
    ports.viewer.look = look;
    this.#applySurface(view);
    this.#bindViewport(view, screen);
    view.setVisible(this.drawing());
    view.on("input", (input) => {
      // Output right after local input draws without waiting for the shared output tick (ADR-0049 decision 6).
      if (input.mouse?.action !== "motion") renderer.noteInput();
      this.#input.input(input);
    });
    view.on("focus", (focused) => this.#input.focus(focused, screen));
    return view;
  }
}
