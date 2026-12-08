import type { TerminalReference } from "@sigo/terminals/contract";
import { useEffect, useEffectEvent, useSyncExternalStore } from "react";

import type { PanePosition } from "./workspace-position.ts";

// Dialogs and split operations return DOM focus within the current tab; cross-scene targets hand off through WindowScene.
const listeners = new Set<() => void>();

function notify() {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

interface PaneFocusRequest extends PanePosition {
  environmentId: string;
  coreId: string;
  input: boolean;
  navigation?: {
    target: HTMLElement;
    resumeSource?: (() => void) | undefined;
  };
}

let focusRequest: PaneFocusRequest | undefined;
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
  pane: Omit<PaneFocusRequest, "input" | "navigation">,
  input = false,
  navigation?: PaneFocusRequest["navigation"],
): void {
  focusRequest?.navigation?.resumeSource?.();
  focusRequest = { ...pane, input, ...(navigation && { navigation }) };
  notify();
}

export function usePaneFocusRequest(reference: TerminalReference, pane: PanePosition | undefined) {
  return useSyncExternalStore(subscribe, () => {
    const request = focusRequest;
    return request &&
      pane &&
      reference.environmentId === request.environmentId &&
      reference.coreId === request.coreId &&
      pane.spaceId === request.spaceId &&
      pane.tabId === request.tabId &&
      pane.paneId === request.paneId
      ? request
      : undefined;
  });
}

/** Clears the focus request once the pane receives focus so subsequent remounts do not steal focus. */
export function settlePaneFocus(request: PaneFocusRequest): void {
  if (focusRequest !== request) return;
  focusRequest = undefined;
  request.navigation?.resumeSource?.();
  notify();
}

/** Cancels any pending navigation focus request once the user moves to another pane or tab. */
export function cancelPaneNavigation(focused?: string) {
  const request = focusRequest;
  if (request?.navigation && request.paneId !== focused) settlePaneFocus(request);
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

let splitBeside: SplitBeside | undefined;

/** Read by Cmd+K: whether a terminal can be opened beside the focused pane, and on which computer and core. */
export function useSplitBeside(): SplitBeside | undefined {
  return useSyncExternalStore(subscribe, () => splitBeside);
}

/** Registered by the main stage: provides the active core when the focused pane can be split; undefined when splitting is unavailable. */
export function useProvideSplitBeside(
  place: Omit<SplitBeside, "split"> | undefined,
  split: SplitBeside["split"],
): void {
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
    splitBeside = current;
    notify();
    return () => {
      if (splitBeside !== current) return;
      splitBeside = undefined;
      notify();
    };
  }, [environmentId, coreId, paneId]);
}
