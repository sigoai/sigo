import { useStore } from "@sigo/state/react";
import type { TerminalReference } from "@sigo/terminals/contract";
import { useEffect, useEffectEvent } from "react";

import type { PanePosition } from "./workbench-position.ts";
import {
  useOptionalWorkbenchStores,
  useWorkbenchStores,
  type WorkbenchStores,
} from "./workbench-stores.tsx";

export interface PaneFocusRequest extends PanePosition {
  environmentId: string;
  coreId: string;
  input: boolean;
  navigation?: {
    target: HTMLElement;
    resumeSource?: (() => void) | undefined;
  };
}

const pausedInputs = new WeakMap<Element, object>();
const paneInputSuspensions = new WeakMap<Element, () => void>();

/** Each terminal session registers synchronous input suspension for its active viewport; pause state survives reconnects on the same viewport. */
export function registerPaneInputSuspension(viewport: Element, suspend: () => void) {
  paneInputSuspensions.set(viewport, suspend);
  return () => {
    if (paneInputSuspensions.get(viewport) === suspend) paneInputSuspensions.delete(viewport);
  };
}

export function paneInputPaused(viewport: Element) {
  return pausedInputs.has(viewport);
}

export function pausePaneInput(viewport: Element) {
  const token = {};
  pausedInputs.set(viewport, token);
  paneInputSuspensions.get(viewport)?.();
  return () => {
    if (pausedInputs.get(viewport) === token) pausedInputs.delete(viewport);
  };
}

/** Requests focus for a pane (by layout pane ID) once mounted or while mounted. Later requests replace earlier ones. */
export function requestPaneFocus(
  stores: WorkbenchStores,
  pane: Omit<PaneFocusRequest, "input" | "navigation">,
  input = false,
  navigation?: PaneFocusRequest["navigation"],
): void {
  const { navigationStore } = stores;
  navigationStore.getState().focusRequest?.navigation?.resumeSource?.();
  navigationStore.setState({ focusRequest: { ...pane, input, ...(navigation && { navigation }) } });
}

const absentFocusStore = {
  getState: () => ({ focusRequest: undefined }),
  getInitialState: () => ({ focusRequest: undefined }),
  subscribe: () => () => undefined,
};

export function usePaneFocusRequest(reference: TerminalReference, pane: PanePosition | undefined) {
  const stores = useOptionalWorkbenchStores();
  return useStore<{ focusRequest: PaneFocusRequest | undefined }, PaneFocusRequest | undefined>(
    stores?.navigationStore ?? absentFocusStore,
    ({ focusRequest: request }) => {
      return request &&
        pane &&
        reference.environmentId === request.environmentId &&
        reference.coreId === request.coreId &&
        pane.spaceId === request.spaceId &&
        pane.tabId === request.tabId &&
        pane.paneId === request.paneId
        ? request
        : undefined;
    },
  );
}

/** Clears the focus request once the pane receives focus so subsequent remounts do not steal focus. */
export function settlePaneFocus(
  stores: WorkbenchStores | undefined,
  request: PaneFocusRequest,
): void {
  if (!stores || stores.navigationStore.getState().focusRequest !== request) return;
  stores.navigationStore.setState({ focusRequest: undefined });
  request.navigation?.resumeSource?.();
}

/** Cancels any pending navigation focus request once the user moves to another pane or tab. */
export function cancelPaneNavigation(stores: WorkbenchStores, focused?: string) {
  const request = stores.navigationStore.getState().focusRequest;
  if (request?.navigation && request.paneId !== focused) settlePaneFocus(stores, request);
}

/** Target where an existing terminal can be split open to the right: the focused pane of the active core in the main stage. */
export interface SplitBeside {
  environmentId: string;
  coreId: string;
  paneId: string;
  split: (address: string, pin?: TerminalPinOptions) => boolean;
}

export interface TerminalPinOptions {
  direction: "right" | "down";
  onExisting: () => void;
  onPinned: (paneId: string) => void;
  onRejected: () => void;
}

/** Read by Cmd+K: whether a terminal can be opened beside the focused pane, and on which computer and core. */
export function useSplitBeside(): SplitBeside | undefined {
  return useStore(useWorkbenchStores().layoutInteractionStore, ({ splitBeside }) => splitBeside);
}

/** Registered by the main stage: provides the active core when the focused pane can be split; undefined when splitting is unavailable. */
export function useProvideSplitBeside(
  place: Omit<SplitBeside, "split"> | undefined,
  split: SplitBeside["split"],
): void {
  const { layoutInteractionStore } = useWorkbenchStores();
  const run = useEffectEvent(split);
  const environmentId = place?.environmentId;
  const coreId = place?.coreId;
  const paneId = place?.paneId;
  useEffect(() => {
    if (!environmentId || !coreId || !paneId) return;
    const current: SplitBeside = {
      environmentId,
      coreId,
      paneId,
      split: (address, pin) => run(address, pin),
    };
    layoutInteractionStore.setState({ splitBeside: current });
    return () => {
      if (layoutInteractionStore.getState().splitBeside !== current) return;
      layoutInteractionStore.setState({ splitBeside: undefined });
    };
  }, [environmentId, coreId, paneId, layoutInteractionStore]);
}
