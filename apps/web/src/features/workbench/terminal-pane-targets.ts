import type { TerminalReference } from "@sigo/terminals/contract";
import { useSyncExternalStore } from "react";

import type {
  GuardedPasteOptions,
  GuardedPasteResult,
  TerminalControlSnapshot,
} from "./terminal-session-types.ts";

// Live registry of mounted terminal panes for Files rail / Peek interactions (Decision 0045, Decision 0081, SIGO-431):
// - Maps each live terminal pane to its guarded-paste handler, control ownership snapshot, and focus function.
// - Tracks the currently highlighted send-target pane (dashed accent frame while Peek selection toolbar is active).
// - Tracks active Files-rail drag payloads so target panes render the Decision 0045 overlay during dragover
//   (HTML5 DnD hides `dataTransfer.getData` until `drop`).

export interface TerminalPaneTargetHandle {
  readonly reference: TerminalReference;
  readonly paneId?: string | undefined;
  readonly title: string;
  getControlSnapshot(): TerminalControlSnapshot;
  guardedPaste(text: string, options?: GuardedPasteOptions): Promise<GuardedPasteResult>;
  focus(): void;
}

export interface ActiveFilesDrag {
  readonly environmentId: string;
  readonly rootHandle: string;
  readonly relativePath: string;
  readonly absolutePath?: string | undefined;
  readonly name: string;
  readonly controlSnapshots: ReadonlyMap<string, TerminalControlSnapshot>;
}

export function terminalTargetKey(reference: TerminalReference): string {
  return `${reference.environmentId}\0${reference.coreId}\0${reference.address}`;
}

const targetsByRef = new Map<string, TerminalPaneTargetHandle>();
const highlightListeners = new Set<() => void>();
const dragListeners = new Set<() => void>();

let highlightedPaneId: string | null = null;
let highlightedTerminalKey: string | null = null;
let activeFilesDrag: ActiveFilesDrag | null = null;

function notifyHighlight(): void {
  for (const listener of highlightListeners) listener();
}

function notifyDrag(): void {
  for (const listener of dragListeners) listener();
}

function subscribeHighlight(listener: () => void): () => void {
  highlightListeners.add(listener);
  return () => highlightListeners.delete(listener);
}

function subscribeDrag(listener: () => void): () => void {
  dragListeners.add(listener);
  return () => dragListeners.delete(listener);
}

/** Register a mounted terminal pane so Peek selection and Files rail actions can target it cleanly. */
export function registerTerminalPaneTarget(handle: TerminalPaneTargetHandle): () => void {
  const key = terminalTargetKey(handle.reference);
  targetsByRef.set(key, handle);
  return () => {
    if (targetsByRef.get(key) === handle) {
      targetsByRef.delete(key);
    }
  };
}

export function getTerminalPaneTarget(
  reference: TerminalReference | undefined,
): TerminalPaneTargetHandle | undefined {
  if (!reference) return undefined;
  return targetsByRef.get(terminalTargetKey(reference));
}

export function findTerminalPaneTargetByPaneId(
  paneId: string | undefined,
): TerminalPaneTargetHandle | undefined {
  if (!paneId) return undefined;
  for (const target of targetsByRef.values()) {
    if (target.paneId === paneId) return target;
  }
  return undefined;
}

/** Snapshot every mounted terminal's current control state (captured when starting a drag or menu). */
export function snapshotAllTerminalControls(): Map<string, TerminalControlSnapshot> {
  const map = new Map<string, TerminalControlSnapshot>();
  for (const [key, target] of targetsByRef) {
    map.set(key, target.getControlSnapshot());
  }
  return map;
}

/** Focus a specific terminal pane by reference (returns true if found and focused). */
export function focusTerminalPaneTarget(reference: TerminalReference | undefined): boolean {
  const target = getTerminalPaneTarget(reference);
  if (!target) return false;
  target.focus();
  return true;
}

/** Highlight (or clear) the target terminal pane with Decision 0045's dashed accent frame (FilePeekWide selection). */
export function setHighlightedSendTarget(
  target: { readonly paneId?: string | undefined; readonly reference?: TerminalReference } | null,
): void {
  const nextPaneId = target?.paneId ?? null;
  const nextKey = target?.reference ? terminalTargetKey(target.reference) : null;
  if (highlightedPaneId === nextPaneId && highlightedTerminalKey === nextKey) return;
  highlightedPaneId = nextPaneId;
  highlightedTerminalKey = nextKey;
  notifyHighlight();
}

export function useIsSendTargetHighlighted(
  paneId: string | undefined,
  reference: TerminalReference | undefined,
): boolean {
  const key = reference ? terminalTargetKey(reference) : null;
  return useSyncExternalStore(
    subscribeHighlight,
    () =>
      (paneId !== undefined && highlightedPaneId === paneId) ||
      (key !== null && highlightedTerminalKey === key),
  );
}

/** Publish the currently dragged Files-rail item (or null when drag ends). */
export function setActiveFilesDrag(next: ActiveFilesDrag | null): void {
  if (activeFilesDrag === next) return;
  activeFilesDrag = next;
  notifyDrag();
}

export function getActiveFilesDrag(): ActiveFilesDrag | null {
  return activeFilesDrag;
}

export function useActiveFilesDrag(): ActiveFilesDrag | null {
  return useSyncExternalStore(subscribeDrag, () => activeFilesDrag);
}
