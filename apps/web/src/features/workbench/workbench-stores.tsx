import type { Scope } from "@sigo/commands";
import type { ShortcutId } from "@sigo/keymap";
import { createStore } from "@sigo/state";
import { createContext, use, useLayoutEffect, useRef, type ReactNode } from "react";

import { ModalStackProvider } from "../../ui/modal-stack-provider.tsx";
import { createModalStackStore } from "../../ui/modal-stack-store.ts";
import type { OpenFilePaneTarget } from "../files/file-pane-requests.ts";
import type { FilePeekTarget } from "../files/file-peek-state.ts";
import {
  readBotHomeRailOpen,
  readFilesRailOpen,
  readSidebarCollapsed,
} from "./chrome-preferences.ts";
import type { FocusedTerminal } from "./focused-terminal.ts";
import type { PaneRenameQueue } from "./layout-pane-rename.ts";
import type { MovePaneTracker } from "./layout-prediction.ts";
import type { DropZone } from "./pane-drop-zone.ts";
import type { PaneFocusRequest, SplitBeside } from "./pane-requests.ts";
import type { PeekTarget } from "./peek/peek-target.ts";
import type { CapturedTerminalCommands, RegisteredShortcut } from "./shortcut-registry.ts";
import type { ActiveFilesDrag, TerminalPaneTargetHandle } from "./terminal-pane-targets.ts";
import type { TerminalRuntimeHost } from "./terminal-runtime/workbench-terminal-session.ts";
import { WindowSceneContext, WindowSceneHandoff, type WindowSceneState } from "./window-scene.ts";
import type { WorkbenchPosition } from "./workbench-position.ts";
import type { WorkbenchChoice } from "./workbench-selection.ts";

export interface WorkbenchNavigationState {
  scene: WindowSceneState;
  choice: WorkbenchChoice | undefined;
  focusedTerminal: FocusedTerminal | undefined;
  focusRequest: PaneFocusRequest | undefined;
}

export interface WorkbenchLayoutInteractionState {
  splitBeside: SplitBeside | undefined;
  filePane: OpenFilePaneTarget | undefined;
  paneDrag: { owner: object; sourcePaneId: string; zone: DropZone | null } | undefined;
  activeFilesDrag: ActiveFilesDrag | null;
  highlightedPaneId: string | null;
  highlightedTerminalKey: string | null;
  paneRenameQueues: ReadonlyMap<string, PaneRenameQueue>;
  movePredictions: ReadonlyMap<string, MovePaneTracker>;
  unsupportedMovePaneComputers: ReadonlySet<string>;
}

export interface WorkbenchPeekState {
  readonly target: PeekTarget | null;
  readonly restoreFocus: boolean;
  readonly location?: string | undefined;
}

export interface WorkbenchPaletteState {
  readonly location: string;
  readonly generation: number;
  readonly open: boolean;
  /** Scope the palette opens in (`⌘⇧P` opens Commands); the root when absent. */
  readonly scope?: Scope | undefined;
  readonly terminalCommands?: CapturedTerminalCommands | undefined;
}

export interface BotRightRailTarget {
  readonly environmentId: string;
  readonly botId: string;
}

export interface WorkbenchChromeState {
  shortcutTargets: ReadonlyMap<ShortcutId, RegisteredShortcut>;
  terminalCommandRevision: number;
  sidebarCollapsed: boolean;
  filesOpen: boolean;
  botHomeOpen: boolean;
  /** Active Bot conversation that failed to load (hides right rail until recovered or switched). */
  botHomeBlockedFor: BotRightRailTarget | null;
  position: WorkbenchPosition | undefined;
  peek: WorkbenchPeekState;
  palette: WorkbenchPaletteState | undefined;
}

/** Clock wake-up granularity: relative labels need minute boundaries; sub-minute countdowns need seconds. */
export type ClockPrecision = "minute" | "second";

const PERIOD_MS = { minute: 60_000, second: 1_000 } satisfies Record<ClockPrecision, number>;

/**
 * Shared relative-time clock (ADR-0049 section 7): one `setTimeout` aligned to the next minute
 * boundary while only minute-granular labels are mounted, switching to one-second ticks only while
 * a second-precision subscriber is mounted.
 */
function createClockStore() {
  const store = createStore(() => ({ now: Date.now() }));
  const subscribe = store.subscribe;
  let listeners = 0;
  let secondListeners = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  function stop() {
    clearTimeout(timer);
    timer = undefined;
  }
  function schedule() {
    stop();
    if (listeners === 0) return;
    const period = PERIOD_MS[secondListeners > 0 ? "second" : "minute"];
    timer = setTimeout(tick, period - (Date.now() % period));
  }
  function tick() {
    store.setState({ now: Date.now() });
    schedule();
  }
  function attach(listener: Parameters<typeof subscribe>[0], precision: ClockPrecision) {
    const unsubscribe = subscribe(listener);
    listeners += 1;
    if (precision === "second") secondListeners += 1;
    if (listeners === 1) tick();
    else if (precision === "second" && secondListeners === 1) schedule();
    let attached = true;
    return () => {
      if (!attached) return;
      attached = false;
      unsubscribe();
      listeners -= 1;
      if (precision === "second") secondListeners -= 1;
      if (listeners === 0) stop();
      else if (precision === "second" && secondListeners === 0) schedule();
    };
  }
  /** Store view whose subscribers keep the clock in one-second ticks while mounted. */
  const seconds = {
    getState: store.getState,
    getInitialState: store.getInitialState,
    subscribe: (listener: Parameters<typeof subscribe>[0]) => attach(listener, "second"),
  };
  return Object.assign(store, {
    subscribe: (listener: Parameters<typeof subscribe>[0]) => attach(listener, "minute"),
    seconds,
    stop,
  });
}

export function createWorkbenchStores() {
  const navigationStore = createStore<WorkbenchNavigationState>(() => ({
    scene: { phase: "idle" },
    choice: undefined,
    focusedTerminal: undefined,
    focusRequest: undefined,
  }));
  const layoutInteractionStore = createStore<WorkbenchLayoutInteractionState>(() => ({
    splitBeside: undefined,
    filePane: undefined,
    paneDrag: undefined,
    activeFilesDrag: null,
    highlightedPaneId: null,
    highlightedTerminalKey: null,
    paneRenameQueues: new Map(),
    movePredictions: new Map(),
    unsupportedMovePaneComputers: new Set(),
  }));
  const chromeStore = createStore<WorkbenchChromeState>(() => ({
    shortcutTargets: new Map(),
    terminalCommandRevision: 0,
    sidebarCollapsed: readSidebarCollapsed(),
    filesOpen: readFilesRailOpen(),
    botHomeOpen: readBotHomeRailOpen(),
    botHomeBlockedFor: null,
    position: undefined,
    peek: { target: null, restoreFocus: true },
    palette: undefined,
  }));
  const clockStore = createClockStore();
  const modalStackStore = createModalStackStore();
  const scene = new WindowSceneHandoff(navigationStore, () => attachments.root);
  const terminalTargets = new Map<string, TerminalPaneTargetHandle>();
  const attachments: {
    epoch: object;
    overlayFocus?: { generation: number; target: HTMLElement | null; input: boolean } | undefined;
    root?: HTMLElement | undefined;
    filePeek?: ((target: FilePeekTarget) => void) | undefined;
    highlightOwner?: object | undefined;
    redraw?: AbortController | undefined;
    remoteWait?: AbortController | undefined;
    shortcutHandlers: Map<ShortcutId, Set<RegisteredShortcut>>;
    terminalCommands: WeakMap<Element, Map<ShortcutId, RegisteredShortcut>>;
    peekObservers: Map<string, () => void>;
    /** Autonomous terminal runtime of this window (ADR-0049), created on first use. */
    terminalRuntime?: TerminalRuntimeHost | undefined;
  } = {
    epoch: {},
    peekObservers: new Map(),
    shortcutHandlers: new Map(),
    terminalCommands: new WeakMap(),
  };
  function reset(localEnvironmentId?: string) {
    const registration = layoutInteractionStore.getState().filePane;
    const filePane = registration?.environmentId === localEnvironmentId ? registration : undefined;
    attachments.epoch = {};
    attachments.redraw?.abort();
    attachments.redraw = undefined;
    attachments.remoteWait?.abort();
    attachments.remoteWait = undefined;
    attachments.highlightOwner = undefined;
    attachments.overlayFocus = undefined;
    for (const queue of layoutInteractionStore.getState().paneRenameQueues.values())
      queue.unsubscribe?.();
    for (const tracker of layoutInteractionStore.getState().movePredictions.values())
      tracker.unsubscribe?.();
    scene.reset();
    scene.selection.reset();
    navigationStore.getState().focusRequest?.navigation?.resumeSource?.();
    navigationStore.setState(navigationStore.getInitialState(), true);
    layoutInteractionStore.setState(
      { ...layoutInteractionStore.getInitialState(), filePane },
      true,
    );
    chromeStore.setState({
      botHomeBlockedFor: null,
      peek: chromeStore.getInitialState().peek,
      palette: undefined,
      position: undefined,
    });
  }
  return {
    scene,
    navigationStore,
    layoutInteractionStore,
    chromeStore,
    clockStore,
    modalStackStore,
    terminalTargets,
    attachments,
    attachRoot(root: HTMLElement) {
      attachments.root = root;
      return () => {
        if (attachments.root === root) attachments.root = undefined;
      };
    },
    registerFilePeek(this: void, opener: (target: FilePeekTarget) => void) {
      attachments.filePeek = opener;
      return () => {
        if (attachments.filePeek === opener) attachments.filePeek = undefined;
      };
    },
    setOverlayFocus(this: void, focus: typeof attachments.overlayFocus) {
      attachments.overlayFocus = focus;
    },
    reset,
    dispose() {
      reset();
      scene.selection.dispose();
      terminalTargets.clear();
      attachments.shortcutHandlers.clear();
      attachments.terminalCommands = new WeakMap();
      for (const stop of attachments.peekObservers.values()) stop();
      attachments.terminalRuntime?.dispose();
      attachments.terminalRuntime = undefined;
      attachments.filePeek = undefined;
      attachments.root = undefined;
      clockStore.stop();
      clockStore.dispose();
      modalStackStore.view.dispose();
      chromeStore.dispose();
      layoutInteractionStore.dispose();
      navigationStore.dispose();
    },
  };
}

export type WorkbenchStores = ReturnType<typeof createWorkbenchStores>;

const WorkbenchStoresContext = createContext<WorkbenchStores | undefined>(undefined);

export function WorkbenchStoresProvider({
  stores,
  children,
}: {
  stores: WorkbenchStores;
  children: ReactNode;
}) {
  const lease = useRef<{ stores: WorkbenchStores; token: object }>(undefined);
  useLayoutEffect(() => {
    const token = {};
    lease.current = { stores, token };
    return () => {
      stores.reset();
      // StrictMode reattaches effects synchronously on the same mounted instance.
      queueMicrotask(() => {
        if (lease.current?.stores === stores && lease.current.token !== token) return;
        stores.dispose();
      });
    };
  }, [stores]);
  return (
    <WorkbenchStoresContext value={stores}>
      <ModalStackProvider store={stores.modalStackStore}>
        <WindowSceneContext value={stores.scene}>{children}</WindowSceneContext>
      </ModalStackProvider>
    </WorkbenchStoresContext>
  );
}

export function useOptionalWorkbenchStores() {
  return use(WorkbenchStoresContext);
}

export function useWorkbenchStores() {
  const stores = useOptionalWorkbenchStores();
  if (!stores) throw new Error("Workbench stores are not mounted.");
  return stores;
}
