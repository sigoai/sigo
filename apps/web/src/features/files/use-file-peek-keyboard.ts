import type { FilesTreeModel } from "@sigo/files/client";
import type { FilesFileKind } from "@sigo/files/contract";
import { useEffect, useEffectEvent } from "react";
import type { RefObject } from "react";

import type { useDesktopBridge } from "../desktop/use-desktop-bridge.ts";
import { consumeFocusKey } from "../workbench/shortcuts.ts";
import type { OpenFilePaneOptions } from "./file-pane-requests.ts";
import type { FilePeekTarget } from "./file-peek-state.ts";
import type { useFileRead } from "./file-read-query.ts";
import type { useCodeLineSelection } from "./file-selection-toolbar.tsx";
import { copyFileText } from "./file-view-shared.tsx";

interface UseFilePeekKeyboardOptions {
  readonly target: FilePeekTarget;
  readonly model: FilesTreeModel;
  readonly sheetRef: RefObject<HTMLElement | null>;
  readonly selection: ReturnType<typeof useCodeLineSelection>;
  readonly readState: ReturnType<typeof useFileRead>;
  readonly desktopBridge: ReturnType<typeof useDesktopBridge>;
  readonly absolutePath: string | undefined;
  readonly onSendSelection: () => void;
  readonly onCloseWithFocus: (restoreTerminal: boolean) => void;
  readonly onMarkPinTransition: () => void;
  readonly onOpenAsPane:
    | ((target: FilePeekTarget, options?: OpenFilePaneOptions, knownKind?: FilesFileKind) => void)
    | undefined;
  readonly onSyncTreePath: (nextPath: string | null) => void;
}

/**
 * Capture-phase keyboard handling for Peek: Esc closes, Cmd/Ctrl+Enter sends the active line
 * selection, Space/Enter close or pin, and arrow keys browse the Files tree.
 */
export function useFilePeekKeyboard({
  target,
  model,
  sheetRef,
  selection,
  readState,
  desktopBridge,
  absolutePath,
  onSendSelection,
  onCloseWithFocus,
  onMarkPinTransition,
  onOpenAsPane,
  onSyncTreePath,
}: UseFilePeekKeyboardOptions) {
  const handleWindowKeyDown = useEffectEvent((event: KeyboardEvent): void => {
    if (event.isComposing || event.keyCode === 229) return;

    const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    // Scratch overlays File Peek; keys typed inside Scratch (including Esc and Cmd+Enter) belong to Scratch.
    if (active?.closest("[data-scratch-sheet]")) return;
    const inMenu = Boolean(active?.closest('[role="menu"], [data-slot="file-peek-menu"]'));
    const inPeek = Boolean(active && sheetRef.current?.contains(active));

    if (
      (event.metaKey || event.ctrlKey) &&
      !event.altKey &&
      !event.shiftKey &&
      event.key === "Enter" &&
      selection.range &&
      !inMenu
    ) {
      event.preventDefault();
      event.stopImmediatePropagation();
      onSendSelection();
      return;
    }

    if (
      event.altKey &&
      (event.metaKey || event.ctrlKey) &&
      !event.shiftKey &&
      event.key.toLowerCase() === "c" &&
      inPeek &&
      !inMenu
    ) {
      event.preventDefault();
      event.stopImmediatePropagation();
      void copyFileText(absolutePath ?? target.path, "Copied path", desktopBridge);
      return;
    }

    if (event.metaKey || event.ctrlKey || event.altKey) return;

    if (event.key === "Escape") {
      // Consume Esc in capture phase so it NEVER leaks to any terminal.
      if (inMenu) return;
      consumeFocusKey(event);
      event.stopImmediatePropagation();
      onCloseWithFocus(true);
      return;
    }

    if (!inPeek || inMenu) return;

    if (event.key === " ") {
      if (active?.closest("button, a, input, textarea, [role='menuitem']")) return;
      consumeFocusKey(event);
      event.stopImmediatePropagation();
      onCloseWithFocus(true);
      return;
    }

    if (event.key === "Enter") {
      if (active?.closest("button, a, input, textarea, [role='tab'], [role='menuitem']")) return;
      consumeFocusKey(event);
      event.stopImmediatePropagation();
      const canPin = readState.status !== "gone" && readState.meta?.kind !== "binary";
      if (canPin && onOpenAsPane) {
        onMarkPinTransition();
        onOpenAsPane(target, undefined, readState.meta?.kind);
      }
      return;
    }

    switch (event.key) {
      case "ArrowDown":
        event.preventDefault();
        event.stopImmediatePropagation();
        onSyncTreePath(model.moveFocus("next"));
        return;
      case "ArrowUp":
        event.preventDefault();
        event.stopImmediatePropagation();
        onSyncTreePath(model.moveFocus("prev"));
        return;
      case "Home":
        event.preventDefault();
        event.stopImmediatePropagation();
        onSyncTreePath(model.moveFocus("first"));
        return;
      case "End":
        event.preventDefault();
        event.stopImmediatePropagation();
        onSyncTreePath(model.moveFocus("last"));
        return;
      case "ArrowRight": {
        event.preventDefault();
        event.stopImmediatePropagation();
        const out = model.handleRightArrow();
        if (out.action === "focus-child") onSyncTreePath(out.path);
        return;
      }
      case "ArrowLeft": {
        event.preventDefault();
        event.stopImmediatePropagation();
        const out = model.handleLeftArrow();
        if (out.action === "focus-parent") onSyncTreePath(out.path);
        return;
      }
      default:
        return;
    }
  });

  useEffect(() => {
    window.addEventListener("keydown", handleWindowKeyDown, true);
    return () => window.removeEventListener("keydown", handleWindowKeyDown, true);
  }, []);
}
