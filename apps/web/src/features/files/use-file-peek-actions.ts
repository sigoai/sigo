import { extractSelectedLinesText, formatSelectionReference } from "@sigo/code-view";
import type { TerminalReference } from "@sigo/terminals/contract";
import { useState } from "react";

import { toast } from "../../ui/index.ts";
import { desktopFileActionResultSchema } from "../desktop/desktop-workbench.ts";
import type { useDesktopBridge } from "../desktop/use-desktop-bridge.ts";
import { getTerminalPaneTarget } from "../workbench/terminal-pane-targets.ts";
import type { TerminalControlSnapshot } from "../workbench/terminal-session-types.ts";
import type { useWorkbenchStores } from "../workbench/workbench-stores.tsx";
import type { FilePeekTarget } from "./file-peek-state.ts";
import type { useFileRead } from "./file-read-query.ts";
import type { useCodeLineSelection } from "./file-selection-toolbar.tsx";
import { copyFileText } from "./file-view-shared.tsx";
import { sendTextToTerminalTarget } from "./files-send-to-terminal.ts";

interface UseFilePeekActionsOptions {
  readonly target: FilePeekTarget;
  readonly absolutePath: string | undefined;
  readonly selection: ReturnType<typeof useCodeLineSelection>;
  readonly readState: ReturnType<typeof useFileRead>;
  readonly desktopBridge: ReturnType<typeof useDesktopBridge>;
  readonly stores: ReturnType<typeof useWorkbenchStores>;
  readonly targetReference: TerminalReference | undefined;
  readonly targetTerminalHandle: ReturnType<typeof getTerminalPaneTarget>;
  readonly onRememberFocusTarget: (reference: TerminalReference) => void;
  readonly selectionControlSnapshotRef: { current: TerminalControlSnapshot | undefined };
  readonly menuControlSnapshotRef: { current: TerminalControlSnapshot | undefined };
  readonly lastSentTargetRef: { current: TerminalReference | null };
}

export function useFilePeekActions({
  target,
  absolutePath,
  selection,
  readState,
  desktopBridge,
  stores,
  targetReference,
  targetTerminalHandle,
  onRememberFocusTarget,
  selectionControlSnapshotRef,
  menuControlSnapshotRef,
  lastSentTargetRef,
}: UseFilePeekActionsOptions) {
  const [sendingSelection, setSendingSelection] = useState(false);

  async function sendText(
    rawText: string,
    expectedControl: TerminalControlSnapshot | undefined,
    updateSnapshot: (next: TerminalControlSnapshot | undefined) => void,
  ): Promise<void> {
    const handle = getTerminalPaneTarget(stores, targetReference);
    if (!handle || !targetReference) {
      toast.error("No active terminal to insert into.");
      return;
    }
    setSendingSelection(true);
    try {
      const outcome = await sendTextToTerminalTarget(handle, rawText, {
        ...(expectedControl && { expectedControl }),
      });
      if (outcome.status === "sent") {
        lastSentTargetRef.current = targetReference;
        onRememberFocusTarget(targetReference);
        updateSnapshot(handle.getControlSnapshot());
        return;
      }
      if (outcome.status === "aborted" && outcome.reason === "taken_over") {
        // Update snapshot so a subsequent deliberate click can implicitly take control.
        updateSnapshot(handle.getControlSnapshot());
        const who = outcome.holderName ?? "Another device";
        toast.error(`${who} just took control of ${handle.title}. Nothing was sent.`);
        return;
      }
      if (outcome.status === "unknown") {
        toast.error("Insert outcome unknown. Check the terminal before retrying.");
        return;
      }
      toast.error(`Could not insert into ${handle.title}.`);
    } finally {
      setSendingSelection(false);
    }
  }

  function handleSendSelection(): void {
    if (!selection.range || sendingSelection) return;
    const referenceText = formatSelectionReference(target.path, selection.range);
    void sendText(referenceText, selectionControlSnapshotRef.current, (next) => {
      selectionControlSnapshotRef.current = next;
    });
  }

  function handleCopySelection(): void {
    if (!selection.range) return;
    const lines =
      readState.status === "ready" || readState.status === "gone"
        ? (readState.document.lines ?? [])
        : [];
    const text = extractSelectedLinesText(lines, selection.range);
    void copyFileText(text, "Copied selection", desktopBridge);
  }

  function handleInsertPath(): void {
    void sendText(target.path, menuControlSnapshotRef.current, (next) => {
      menuControlSnapshotRef.current = next;
    });
  }

  async function handleOpenInEditor(): Promise<void> {
    if (!desktopBridge?.files || !absolutePath) return;
    const raw = await desktopBridge.files.openPath(absolutePath);
    const parsed = desktopFileActionResultSchema.safeParse(raw);
    if (!parsed.success || !parsed.data.ok) {
      toast.error("Could not open file in editor.");
    }
  }

  async function handleRevealInFinder(): Promise<void> {
    if (!desktopBridge?.files || !absolutePath) return;
    const raw = await desktopBridge.files.revealInFolder(absolutePath);
    const parsed = desktopFileActionResultSchema.safeParse(raw);
    if (!parsed.success || !parsed.data.ok) {
      toast.error("Could not reveal file in Finder.");
    }
  }

  return {
    sendingSelection,
    targetTerminalHandle,
    handleSendSelection,
    handleCopySelection,
    handleInsertPath,
    handleOpenInEditor,
    handleRevealInFinder,
  };
}
