// Runtime-owned terminal session (ADR-0049 decision 1): one per live terminal placed in a core's layout, created by the
// WorkbenchTerminalRuntime from topology rather than by a React pane. It keeps the full local presentation pipeline running
// (data channel mount, parser worker screen SAB, renderer slot binding through the stage, takeover, presize, guarded input and
// paste) with its terminal view mounted in a detached host element. While the pane's Tab is shown, the shell card adopts the
// session: the host moves under the card's scroll anchor and the session binds to the card's viewport; when the Tab hides, the
// card unmounts and the host is detached again, so hidden Tabs cost no document DOM.
// React-free: the shell publishes plain values through `adopt` and reads connection state from `state`.
import { createStore, type StoreApi } from "@sigo/state";
import type { ControlHolder, TerminalGrid } from "@sigo/terminals/contract";

import type { DesktopWorkbench } from "../../desktop/desktop-workbench.ts";
import { environmentKey, type EnvironmentClient } from "../../environment/environment-api.ts";
import { requestOpenFilePeek } from "../../files/file-pane-requests.ts";
import { createTerminalFileLinkAction } from "../../files/terminal-file-links.ts";
import type { CanvasStage } from "../canvas-stage.ts";
import { captureTerminalAttachment, registerTerminalPaneTarget } from "../terminal-pane-targets.ts";
import type {
  GuardedPasteOptions,
  GuardedPasteResult,
  TakeoverNotice,
  TerminalControlSnapshot,
  ViewerConnection,
  ViewStatus,
} from "../terminal-session-types.ts";
import { startTerminalSession, type TerminalSession } from "../terminal-session.ts";
import { exposeTerminalRuntimeHooks } from "../terminal-test-hooks.ts";
import type { AttachTerminalViewport } from "../terminal-viewport.ts";
import type { WindowSceneHandoff } from "../window-scene.ts";
import type { WorkbenchStores } from "../workbench-stores.tsx";
import {
  WorkbenchTerminalRuntime,
  type RuntimeSession,
  type RuntimeTerminalSpec,
} from "./workbench-terminal-runtime.ts";

/** Per-core dependencies the shell provides to its runtime scope (read lazily; refreshed on every shell render). */
export interface RuntimeScopeDeps {
  readonly client: EnvironmentClient;
  readonly stage: CanvasStage;
  readonly windowScene: WindowSceneHandoff | undefined;
  readonly desktopBridge: DesktopWorkbench | undefined;
  readonly computerName: string | undefined;
  readonly fontSize: number;
  readonly fontFamily: string;
  /** Core or Machine target lost: input pauses and the last frame stays. */
  readonly coreLost: boolean;
  readonly onConnectionEnd: () => void;
}

/** The shell card that currently shows the session (values refreshed on every card render). */
export interface TerminalShell {
  readonly viewport: HTMLDivElement;
  /** Element the session's host is appended to (`.terminal-scroll-anchor`). */
  readonly anchor: HTMLElement;
  readonly attachViewport: AttachTerminalViewport;
  readonly visible: boolean;
  readonly preparing: boolean;
  readonly coreLost: boolean;
  readonly fontSize: number;
  readonly fontFamily: string;
  readonly title: string;
  reportViewers(viewers: readonly ControlHolder[]): void;
  onFrame(at: number): void;
  onConnectionEnd(): void;
  focus(): void;
}

/** Connection state the shell renders (formerly React state of each pane). */
export interface TerminalSessionView {
  readonly status: ViewStatus;
  readonly grid: TerminalGrid | undefined;
  readonly error: string;
  readonly notice: TakeoverNotice | undefined;
  readonly recoveryGated: boolean;
}

export interface ShellAdoption {
  /** Shell values changed (visibility, font, loss): apply them to the running session. */
  update(shell: TerminalShell): void;
  release(): void;
}

/** Session view before the first connection report (also the stand-in while a runtime-owned pane waits for its session). */
export const INITIAL_SESSION_VIEW: TerminalSessionView = {
  status: "connecting",
  grid: undefined,
  error: "",
  notice: undefined,
  recoveryGated: false,
};

/** Keep recovering sessions gated from render 0 so async pipeline startup never flashes an ungated screen. */
export function initialSessionView(recovery = false): TerminalSessionView {
  return recovery ? { ...INITIAL_SESSION_VIEW, recoveryGated: true } : INITIAL_SESSION_VIEW;
}

/** A value or an updater of the previous value (the shape of React `SetStateAction`, kept React-free). */
export type Update<T> = T | ((previous: T) => T);

/** Apply an `Update` to the current value. */
export function resolveUpdate<T>(update: Update<T>, current: T): T {
  return typeof update === "function" ? (update as (previous: T) => T)(current) : update;
}

export class WorkbenchTerminalSession implements RuntimeSession {
  readonly spec: RuntimeTerminalSpec;
  /** Inner screen container: the terminal view lives here, attached to the document only while a shell card adopts it. */
  readonly host: HTMLDivElement;
  readonly connection: { current: ViewerConnection | null } = { current: null };
  readonly session: { current: TerminalSession | null } = { current: null };
  readonly state: StoreApi<TerminalSessionView>;
  readonly #deps: () => RuntimeScopeDeps;
  readonly #stores: WorkbenchStores;
  #shell: TerminalShell | undefined;
  #attempt = 0;
  /** The runtime shows this session (its Tab is the selected Tab of a shown layer); a card adopting it does not override this. */
  #shown = false;
  #disposed = false;
  readonly #unregisterTarget: () => void;

  constructor(spec: RuntimeTerminalSpec, deps: () => RuntimeScopeDeps, stores: WorkbenchStores) {
    this.spec = spec;
    this.#deps = deps;
    this.#stores = stores;
    this.host = document.createElement("div");
    this.host.className = "terminal-canvas-host";
    this.state = createStore<TerminalSessionView>(() => initialSessionView(spec.recovery));
    // The terminal moved from Peek into the layout: release the Peek's observer before this mount opens.
    const { reference } = spec;
    stores.attachments.peekObservers.get(
      JSON.stringify([
        environmentKey(deps().client.target),
        reference.coreId,
        reference.terminalId,
      ]),
    )?.();
    this.#unregisterTarget = registerTerminalPaneTarget(stores, {
      reference,
      paneId: spec.position.pane,
      title: spec.title,
      getControlSnapshot: () => this.controlSnapshot(),
      captureAttachment: () => captureTerminalAttachment(this.connection),
      guardedPaste: (text, options) => this.guardedPaste(text, options),
      bindFileUpload: (expected, signal) =>
        this.connection.current?.localVt?.bindFileUpload(expected, signal),
      focus: () => this.#shell?.focus(),
    });
    this.#start();
  }

  controlSnapshot(): TerminalControlSnapshot {
    return this.connection.current?.localVt?.controlSnapshot() ?? { owner: "none", epoch: 0 };
  }

  guardedPaste(text: string, options?: GuardedPasteOptions): Promise<GuardedPasteResult> {
    const localVt = this.connection.current?.localVt;
    if (!localVt) return Promise.resolve({ status: "aborted", reason: "unavailable" });
    return localVt.guardedPaste(text, options);
  }

  setShown(shown: boolean): void {
    if (this.#shown === shown) return;
    this.#shown = shown;
    this.session.current?.applyVisibility();
  }

  /** The pane's card mounted in the shown scene: move the view under it and bind its viewport in the same task. */
  adopt(shell: TerminalShell): ShellAdoption {
    let adopted = shell;
    this.#shell = adopted;
    adopted.anchor.append(this.host);
    this.#bind();
    return {
      update: (next) => {
        if (this.#shell !== adopted) return;
        const fontChanged =
          adopted.fontSize !== next.fontSize || adopted.fontFamily !== next.fontFamily;
        adopted = next;
        this.#shell = next;
        const current = this.session.current;
        current?.applyVisibility();
        current?.applyCoreLost();
        if (fontChanged) current?.applyFont();
      },
      release: () => {
        if (this.#shell !== adopted) return;
        this.#shell = undefined;
        adopted.reportViewers([]);
        this.host.remove();
        this.#bind();
      },
    };
  }

  /** Reconnect (retry, palette change, stream ended while hidden): restart the pipeline under takeover arbitration. */
  restart(): void {
    if (this.#disposed) return;
    this.#attempt += 1;
    this.session.current?.dispose();
    this.session.current = null;
    this.state.setState({ status: "connecting", recoveryGated: true });
    this.#start();
    this.#bind();
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#unregisterTarget();
    this.session.current?.dispose();
    this.session.current = null;
    this.host.remove();
  }

  /** Apply the current shell (or its absence) to the running session. */
  #bind() {
    const current = this.session.current;
    if (!current) return;
    current.viewportChanged();
    current.applyVisibility();
    current.applyCoreLost();
    current.applyFont();
  }

  #start() {
    const { spec } = this;
    const deps = this.#deps();
    const { reference } = spec;
    const set = (patch: Partial<TerminalSessionView>) => {
      if (!this.#disposed) this.state.setState(patch);
    };
    const session = startTerminalSession({
      client: deps.client,
      windowScene: deps.windowScene,
      reference,
      stage: deps.stage,
      position: spec.position,
      fileLinks: createTerminalFileLinkAction({
        openPeek: (target) => requestOpenFilePeek(this.#stores, target),
        client: deps.client,
        desktopBridge: deps.desktopBridge,
        reference,
        computerName: () => this.#deps().computerName,
        terminalTitle: () => this.#shell?.title ?? spec.title,
      }),
      host: () => this.host,
      viewport: () => this.#shell?.viewport ?? null,
      attachViewport: (view, rows, ownsGrid) => this.#shell?.attachViewport(view, rows, ownsGrid),
      connection: this.connection,
      visible: () => this.#shown && (this.#shell?.visible ?? false),
      preparing: () => this.#shell?.preparing ?? false,
      coreLost: () => this.#shell?.coreLost ?? this.#deps().coreLost,
      recovery: spec.recovery || this.#attempt > 0,
      fontSize: () => this.#shell?.fontSize ?? this.#deps().fontSize,
      fontFamily: () => this.#shell?.fontFamily ?? this.#deps().fontFamily,
      setAttempt: () => queueMicrotask(() => this.restart()),
      setStatus: (status) => set({ status }),
      setGrid: (grid) => set({ grid }),
      setError: (update) => set({ error: resolveUpdate(update, this.state.getState().error) }),
      setNotice: (update) => set({ notice: resolveUpdate(update, this.state.getState().notice) }),
      setRecoveryGated: (recoveryGated) => set({ recoveryGated }),
      reportViewers: (viewers) => this.#shell?.reportViewers(viewers),
      onFrame: (at) => this.#shell?.onFrame(at),
      onConnectionEnd: () => {
        if (this.#shell) this.#shell.onConnectionEnd();
        else this.#deps().onConnectionEnd();
      },
    });
    this.session.current = session;
  }
}

/** One runtime per window: scopes register their dependencies, and sessions read them lazily. */
export class TerminalRuntimeHost {
  readonly runtime: WorkbenchTerminalRuntime<WorkbenchTerminalSession>;
  readonly #deps = new Map<string, () => RuntimeScopeDeps>();

  constructor(stores: WorkbenchStores) {
    this.runtime = new WorkbenchTerminalRuntime((spec) => {
      const key = JSON.stringify([spec.reference.environmentId, spec.reference.coreId]);
      const deps = () => {
        const read = this.#deps.get(key);
        if (!read) throw new Error("Terminal runtime scope has no dependencies");
        return read();
      };
      return new WorkbenchTerminalSession(spec, deps, stores);
    });
    exposeTerminalRuntimeHooks(() =>
      [...this.runtime.slots()].map(({ spec, session }) => ({
        address: spec.reference.terminalId,
        tab: spec.position.tab.tab,
        host: session.host,
        grid: () => session.state.getState().grid,
      })),
    );
  }

  /** Provide a core's dependencies before its scope opens sessions. */
  provide(environmentId: string, coreId: string, deps: () => RuntimeScopeDeps): () => void {
    const key = JSON.stringify([environmentId, coreId]);
    this.#deps.set(key, deps);
    return () => {
      if (this.#deps.get(key) === deps) this.#deps.delete(key);
    };
  }

  dispose(): void {
    this.runtime.dispose();
    this.#deps.clear();
  }
}
