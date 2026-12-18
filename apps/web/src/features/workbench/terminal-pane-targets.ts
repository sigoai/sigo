import { useStore } from "@sigo/state/react";
import type { TerminalReference } from "@sigo/terminals/contract";

import type {
  GuardedPasteOptions,
  GuardedPasteResult,
  TerminalControlSnapshot,
  TerminalFileUploadBinding,
  ViewerConnection,
} from "./terminal-session-types.ts";
import { useWorkbenchStores, type WorkbenchStores } from "./workbench-stores.tsx";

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
  /** Check that an async drop still targets the same visible terminal session. */
  captureAttachment?(): () => boolean;
  guardedPaste(text: string, options?: GuardedPasteOptions): Promise<GuardedPasteResult>;
  bindFileUpload?(
    expected: TerminalControlSnapshot,
    signal: AbortSignal,
  ): TerminalFileUploadBinding | undefined;
  focus(): void;
}

export function captureTerminalAttachment(connection: { current: ViewerConnection | null }) {
  const viewer = connection.current;
  if (!viewer) return () => false;
  const { terminal, visibilityRevision, inputRevision } = viewer;
  const mounted = viewer.localVt?.captureMount();
  return () =>
    connection.current === viewer &&
    !!terminal &&
    !!mounted?.() &&
    viewer.terminal === terminal &&
    viewer.visible &&
    !viewer.signal.aborted &&
    viewer.visibilityRevision === visibilityRevision &&
    viewer.inputRevision === inputRevision;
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
  return `${reference.environmentId}\0${reference.coreId}\0${reference.terminalId}`;
}

/** Register a mounted terminal pane so Peek selection and Files rail actions can target it cleanly. */
export function registerTerminalPaneTarget(
  stores: WorkbenchStores,
  handle: TerminalPaneTargetHandle,
): () => void {
  const key = terminalTargetKey(handle.reference);
  const targetsByRef = stores.terminalTargets;
  targetsByRef.set(key, handle);
  return () => {
    if (targetsByRef.get(key) === handle) {
      targetsByRef.delete(key);
    }
  };
}

export function getTerminalPaneTarget(
  stores: WorkbenchStores,
  reference: TerminalReference | undefined,
): TerminalPaneTargetHandle | undefined {
  if (!reference) return undefined;
  return stores.terminalTargets.get(terminalTargetKey(reference));
}

/** Snapshot every mounted terminal's current control state (captured when starting a drag or menu). */
export function snapshotAllTerminalControls(
  stores: WorkbenchStores,
): Map<string, TerminalControlSnapshot> {
  const map = new Map<string, TerminalControlSnapshot>();
  for (const [key, target] of stores.terminalTargets) {
    map.set(key, target.getControlSnapshot());
  }
  return map;
}

/** Focus a specific terminal pane by reference (returns true if found and focused). */
export function focusTerminalPaneTarget(
  stores: WorkbenchStores,
  reference: TerminalReference | undefined,
): boolean {
  const target = getTerminalPaneTarget(stores, reference);
  if (!target) return false;
  target.focus();
  return true;
}

/** Highlight (or clear) the target terminal pane with Decision 0045's dashed accent frame (FilePeekWide selection). */
export function highlightSendTarget(
  stores: WorkbenchStores,
  target: { readonly paneId?: string | undefined; readonly reference: TerminalReference },
): () => void {
  const { layoutInteractionStore, attachments } = stores;
  const owner = {};
  attachments.highlightOwner = owner;
  layoutInteractionStore.setState({
    highlightedPaneId: target.paneId ?? null,
    highlightedTerminalKey: terminalTargetKey(target.reference),
  });
  return () => {
    if (attachments.highlightOwner !== owner) return;
    attachments.highlightOwner = undefined;
    layoutInteractionStore.setState({ highlightedPaneId: null, highlightedTerminalKey: null });
  };
}

export function useIsSendTargetHighlighted(
  paneId: string | undefined,
  reference: TerminalReference | undefined,
): boolean {
  const key = reference ? terminalTargetKey(reference) : null;
  return useStore(
    useWorkbenchStores().layoutInteractionStore,
    ({ highlightedPaneId, highlightedTerminalKey }) =>
      (paneId !== undefined && highlightedPaneId === paneId) ||
      (key !== null && highlightedTerminalKey === key),
  );
}

/** Publish the currently dragged Files-rail item (or null when drag ends). */
export function setActiveFilesDrag(stores: WorkbenchStores, next: ActiveFilesDrag | null): void {
  const { layoutInteractionStore } = stores;
  if (layoutInteractionStore.getState().activeFilesDrag !== next) {
    layoutInteractionStore.setState({ activeFilesDrag: next });
  }
}

export function getActiveFilesDrag(stores: WorkbenchStores): ActiveFilesDrag | null {
  return stores.layoutInteractionStore.getState().activeFilesDrag;
}

export function useActiveFilesDrag(): ActiveFilesDrag | null {
  return useStore(
    useWorkbenchStores().layoutInteractionStore,
    ({ activeFilesDrag }) => activeFilesDrag,
  );
}
