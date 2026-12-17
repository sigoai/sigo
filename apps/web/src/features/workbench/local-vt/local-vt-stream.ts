// Stream mounting and view lifecycle for a local terminal pane (ADR-0028): attach to the data channel, mount the terminal view and register
// with the stage once screen SAB and local grid arrive; frames follow the SAB frame by frame. Remote environments via Relay mount/unmount per
// policy (SIGO-293): retain the old screen on disconnect and remount with backoff, swapping in the new screen only once the first frame arrives;
// terminate immediately and clear the screen on revocation. Mount events are routed to takeover (LocalVtAttention) and input (LocalVtInput).
import { markPhase } from "@sigo/relay/channel-client";
import type { TerminalGrid } from "@sigo/terminals/contract";

import { isDevHudEnabled } from "../../dev-hud/dev-hud-runtime.ts";
import type { AttachTerminalViewport } from "../terminal-viewport.ts";
import { LatencyPresentation } from "./latency-presentation.ts";
import { LocalQueryFailed, type LocalMount } from "./local-channel.ts";
import type { LocalVtAttention } from "./local-vt-attention.ts";
import { terminalFileRequest, writeTerminalClipboard } from "./local-vt-file-links.ts";
import { ScreenFollower } from "./local-vt-follower.ts";
import type { LocalVtInput } from "./local-vt-input.ts";
import {
  applyEnded,
  applyUnmounted,
  type LifecycleHost,
  reportStreamReady,
  retainsScreen,
} from "./local-vt-lifecycle.ts";
import { stagePresize } from "./local-vt-stage-presize.ts";
import { LocalVtStreamEvents } from "./local-vt-stream-events.ts";
import {
  applySurface,
  bindViewport,
  initialPeekGrid,
  mountLocalTerminalView,
  type StreamParts,
} from "./local-vt-view.ts";
import { remoteMountKey, type RemoteMountLease } from "./remote-mounts.ts";
import { ScreenModel } from "./screen-model.ts";
import { StreamMountPolicy } from "./stream-mount-policy.ts";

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
  readonly #follower: ScreenFollower;
  readonly #events: LocalVtStreamEvents;
  #detachViewport: ReturnType<AttachTerminalViewport> | undefined;
  #leaveStage: (() => void) | undefined;

  constructor(parts: StreamParts) {
    this.#parts = parts;
    if (isDevHudEnabled())
      this.#latency = new LatencyPresentation(parts.renderer, parts.ports.signal);
    const { reference } = parts.ports;
    this.#address = remoteMountKey(reference.coreId, reference.terminalId);
    // Mount policy must exist before #events captures it in its host object.
    this.#policy = new StreamMountPolicy({
      remote: Boolean(parts.ports.remote),
      peek: Boolean(parts.ports.peek),
    });
    this.#follower = new ScreenFollower({
      signal: parts.ports.signal,
      renderer: parts.renderer,
      address: this.#address,
      drawing: () => this.drawing(),
      model: () => this.#model,
      mount: () => this.#mount,
      view: () => this.#parts.ports.viewer.terminal,
      onFrame: parts.ports.onFrame,
      onSynced: () => this.#detachViewport?.historySynced(),
      onRestored: () => undefined,
    });
    this.#events = this.#createEvents();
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
    this.#follower.recalibrate(this.drawing());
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
    this.#follower.resetCell();
    const { position, stage } = this.#parts.ports;
    const viewport = this.#parts.ports.viewport();
    const at = position ?? viewport;
    const initialGrid = initialPeekGrid(this.#parts.ports, this.drawing(), viewport);
    const sizeHint = initialGrid ?? (at ? stage?.predictGrid(at) : undefined);
    const attached: LocalMount = this.#parts.channel.mount(
      this.#parts.ports.reference,
      this.drawing(),
      (event) => {
        if (this.#mount === attached) this.#events.route(event);
      },
      {
        retainScreen: this.#retainsScreen,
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
    // New mount needs the current cell size (the follow pass syncs it).
    this.#follower.wake();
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
    reportStreamReady({
      ports: this.#parts.ports,
      address: this.#address,
      drawn: () => this.#drawn,
      firstScreen: () => this.#firstScreen,
      reconnecting: () => this.#reconnecting,
      setReconnecting: (reconnecting) => {
        this.#reconnecting = reconnecting;
      },
      attention: () => this.#attention,
    });
  }

  /** Dispose renderer (once). */
  release(): void {
    if (this.#released) return;
    this.#released = true;
    this.#parts.renderer.dispose();
  }

  /** Pane unmounted: stop frame loop, leave stage, and detach stream. */
  dispose(): void {
    this.#follower.stop();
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
    if (container) applySurface(this.#parts, view, this.#mount);
    this.#detachViewport = bindViewport(this.#parts, view, model, this.#attention);
    this.#detachViewport?.reveal();
  }

  /** Stage switched pane to foreground in place: lay out viewport synchronously and jump to latest. */
  reveal(): void {
    this.#detachViewport?.reveal();
  }

  #lifecycleHost(): LifecycleHost {
    return {
      ports: this.#parts.ports,
      policy: this.#policy,
      input: () => this.#input,
      attention: () => this.#attention,
      mountWhenReady: () => this.#mountWhenReady(),
      showScreen: (buffer) => this.#showScreen(buffer),
      heldScreen: () => this.#heldScreen,
      setHeldScreen: (buffer) => {
        this.#heldScreen = buffer;
      },
      view: () => this.#parts.ports.viewer.terminal,
      model: () => this.#model,
      detachViewport: () => this.#detachViewport,
      detach: () => this.detach(),
      releaseLease: () => {
        this.#lease?.release();
        this.#lease = undefined;
      },
      stopFollowing: () => this.#follower.stop(),
      settleRetained: () => undefined,
      setFinished: () => {
        this.#finished = true;
      },
      reconnecting: () => this.#reconnecting,
      setReconnecting: (reconnecting) => {
        this.#reconnecting = reconnecting;
      },
      beginRecovery: () => this.#attention.beginRecovery(),
      retryTimer: () => this.#retryTimer,
      setRetryTimer: (timer) => {
        this.#retryTimer = timer;
      },
      attach: () => this.attach(),
      leaseMounted: () => this.#lease?.mounted,
      hasLease: () => this.#lease !== undefined,
      clearScreen: () => this.#clearScreen(),
    };
  }

  #createEvents(): LocalVtStreamEvents {
    return new LocalVtStreamEvents({
      renderer: this.#parts.renderer,
      ports: this.#parts.ports,
      policy: this.#policy,
      attention: () => this.#attention,
      input: () => this.#input,
      detachViewport: () => this.#detachViewport,
      reconnecting: () => this.#reconnecting,
      setReconnecting: (reconnecting) => {
        this.#reconnecting = reconnecting;
      },
      setPty: (grid) => {
        this.#pty = grid;
        this.#attention.ptySized(grid);
        this.#parts.ports.setGrid(grid);
      },
      gridChanged: (cols, rows) => this.#gridChanged(cols, rows),
      clipboard: (text) => writeTerminalClipboard(this.#parts.ports, text),
      beginRecovery: () => {
        this.#attention.beginRecovery();
        this.#reconnecting = true;
        this.#parts.ports.onDrop();
      },
      showScreen: (buffer) => this.#showScreen(buffer),
      heldScreen: () => this.#heldScreen,
      setHeldScreen: (buffer) => {
        this.#heldScreen = buffer;
      },
      // Hold a replacement SAB only while remounting/reconnecting before first frame arrives;
      // live SAB growth or compaction on an already-ready mount has no pending `ready` event.
      retainsScreen: () => this.#retainsScreen && (!this.#firstScreen || this.#reconnecting),
      reportReady: () => this.reportReady(),
      mountWhenReady: () => this.#mountWhenReady(),
      markFirstScreen: () => {
        this.#policy.firstScreen();
        this.#firstScreen = true;
        if (
          (import.meta.env.DEV || import.meta.env.VITE_SIGO_TEST_HOOKS === "1") &&
          this.#parts.ports.remote
        )
          markPhase(this.#parts.ports.reference.environmentId, "terminal-first-frame");
        for (const notify of this.#firstScreenWaiters.splice(0)) notify();
      },
      refreshView: () => this.#parts.ports.viewer.terminal?.refresh(),
      publishedFrame: (frame, traces) => {
        if (!this.#heldScreen) this.#latency?.published(frame, traces);
      },
      unmounted: (reason) => applyUnmounted(this.#lifecycleHost(), reason),
      ended: (reason) => applyEnded(this.#lifecycleHost(), reason),
    });
  }

  #gridChanged(cols: number, rows: number) {
    const restore = this.#detachViewport?.rememberReflow(cols);
    if (restore) this.#follower.rememberReflow(restore);
    this.#drawn = { cols, rows };
    if (!this.#reconnecting) this.#parts.ports.viewer.terminal?.resize(cols, rows);
    // Local client determines grid (holds control or takeover sent): screen is laid out for this pane, no "full screen" zoom needed, restore base font size.
    const ownsGrid = this.#attention.ownsGrid();
    if (ownsGrid || this.#parts.ports.peek) this.#detachViewport?.commitGrid(ownsGrid);
    return this.#mountWhenReady();
  }

  /** Retry an interrupted mount without disposing its displayed frame. */
  retry(): boolean {
    if (this.#released || !this.#reconnecting || this.#parts.ports.signal.aborted) return false;
    if (this.#mount) this.detach();
    this.attach();
    return true;
  }

  /** A remounting pane keeps its shown screen until the new mount's first frame arrives. */
  get #retainsScreen(): boolean {
    return retainsScreen(
      this.#policy,
      this.#model,
      this.#parts.ports.viewer.terminal,
      this.#reconnecting,
    );
  }

  /** Revocation: terminate immediately and clear the screen (leave no terminal content from this environment). */
  #clearScreen() {
    this.detach();
    this.#leaveStage?.();
    this.#leaveStage = undefined;
    this.#follower.stop();
    const { viewer } = this.#parts.ports;
    viewer.terminal?.dispose();
    delete viewer.terminal;
    this.#model = undefined;
    this.release();
  }

  #showScreen(buffer: SharedArrayBuffer) {
    this.#latency?.reset();
    this.#follower.setWords(new Int32Array(buffer));
    if (this.#model) this.#model.replace(buffer);
    else
      this.#model = new ScreenModel(
        buffer,
        (start, count) =>
          this.#mount ? this.#mount.history(start, count) : Promise.reject(new LocalQueryFailed()),
        this.#follower.wake,
      );
    this.#parts.renderer.attachScreen(buffer);
    this.#follower.wake();
  }

  #mountWhenReady() {
    const { ports, renderer } = this.#parts;
    const { viewer } = ports;
    if (viewer.terminal || !this.#model || !this.#drawn) return;
    const view = mountLocalTerminalView({
      parts: this.#parts,
      mount: () => this.#mount,
      attention: this.#attention,
      input: this.#input,
      model: this.#model,
      size: this.#drawn,
      onCell: () => this.#follower.syncCell(),
      onDetach: (detach) => {
        this.#detachViewport = detach;
      },
      terminalFile: (action, link, signal) =>
        terminalFileRequest(
          {
            ports: this.#parts.ports,
            mount: () => this.#mount,
            mountSignal: () => this.#mountAbort?.signal,
            firstScreen: () => this.#firstScreen,
            firstScreenWaiters: this.#firstScreenWaiters,
          },
          action,
          link,
          signal,
        ),
    });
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
        ...stagePresize(this.#policy.presizes, attention),
      });
    this.#follower.start();
    // Clicked before mounting (waiting for first screen): followLayout takes control once layout engine provides the grid.
    this.reportReady();
    // Mounting is passive (fills only a vacant terminal at this size); focus that landed on the pane earlier is held as user attention.
    // Scratch (`takeControlOnOpen`) counts summoning itself as user attention so it immediately claims the grid even if another device held it.
    attention.claim(ports.peek?.takeControlOnOpen ? "user" : "passive");
  }
}
