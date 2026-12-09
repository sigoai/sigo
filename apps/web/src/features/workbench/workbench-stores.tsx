import type { ShortcutId } from "@sigo/keymap";
import { createStore } from "@sigo/state";
import { createContext, use, useLayoutEffect, useRef, type ReactNode } from "react";

import { ModalStackProvider } from "../../ui/modal-stack-provider.tsx";
import { createModalStackStore } from "../../ui/modal-stack-store.ts";
import type { OpenFilePaneTarget } from "../files/file-pane-requests.ts";
import type { FilePeekTarget } from "../files/file-peek-state.ts";
import { readFilesRailOpen, readSidebarCollapsed } from "./chrome-preferences.ts";
import type { FocusedTerminal } from "./focused-terminal.ts";
import type { MovePaneTracker } from "./layout-prediction.ts";
import type { DropZone } from "./pane-drop-zone.ts";
import type { PaneFocusRequest, SplitBeside } from "./pane-requests.ts";
import type { PeekTarget } from "./peek/peek-target.ts";
import type { RegisteredShortcut } from "./shortcuts.ts";
import type { ActiveFilesDrag, TerminalPaneTargetHandle } from "./terminal-pane-targets.ts";
import { WindowSceneContext, WindowSceneHandoff, type WindowSceneState } from "./window-scene.ts";
import type { WorkbenchChoice } from "./workbench-selection.ts";
import type { WorkspacePosition } from "./workspace-position.ts";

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
}

export interface WorkbenchChromeState {
  shortcutTargets: ReadonlyMap<ShortcutId, RegisteredShortcut>;
  sidebarCollapsed: boolean;
  filesOpen: boolean;
  position: WorkspacePosition | undefined;
  peek: WorkbenchPeekState;
  palette: WorkbenchPaletteState | undefined;
}

function createClockStore() {
  const store = createStore(() => ({ now: Date.now() }));
  const subscribe = store.subscribe;
  let listeners = 0;
  let interval: ReturnType<typeof setInterval> | undefined;
  function tick() {
    store.setState({ now: Date.now() });
  }
  function stop() {
    clearInterval(interval);
    interval = undefined;
  }
  return Object.assign(store, {
    subscribe(listener: Parameters<typeof subscribe>[0]) {
      const unsubscribe = subscribe(listener);
      listeners += 1;
      if (listeners === 1) {
        interval = setInterval(tick, 1_000);
        tick();
      }
      let attached = true;
      return () => {
        if (!attached) return;
        attached = false;
        unsubscribe();
        listeners -= 1;
        if (listeners === 0) stop();
      };
    },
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
    movePredictions: new Map(),
    unsupportedMovePaneComputers: new Set(),
  }));
  const chromeStore = createStore<WorkbenchChromeState>(() => ({
    shortcutTargets: new Map(),
    sidebarCollapsed: readSidebarCollapsed(),
    filesOpen: readFilesRailOpen(),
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
    peekObservers: Map<string, () => void>;
  } = { epoch: {}, peekObservers: new Map(), shortcutHandlers: new Map() };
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
      for (const stop of attachments.peekObservers.values()) stop();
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
