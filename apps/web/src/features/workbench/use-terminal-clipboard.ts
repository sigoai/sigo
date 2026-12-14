import type { TerminalPasteBlock, TerminalPasteFailure, TerminalView } from "@sigo/terminal-view";
import { ImagePasteFailure, terminalImageNotice } from "@sigo/terminals/client";
import { useRef, useState, type RefObject } from "react";

import { useDesktopBridge } from "../desktop/use-desktop-bridge.ts";
import { holderDisplayName } from "../files/files-send-to-terminal.ts";
import { formatLocalFileDrop } from "../files/local-file-drop.ts";
import type { TerminalFilePasteHandler } from "../files/terminal-file-upload.ts";
import { readTerminalAutoCopy } from "../settings/terminal-keyboard-preferences.ts";
import { canRunShortcut, consumeNativePaste, isShortcutTarget, useShortcut } from "./shortcuts.ts";
import type { ViewerConnection } from "./terminal-session-types.ts";
import {
  clipboardEventImage,
  clipboardFailure,
  userTerminalClipboard,
  type TerminalClipboardContent,
} from "./user-terminal-clipboard.ts";

const pasteReason: Record<Exclude<TerminalPasteFailure, "empty">, string> = {
  inactive: "Enter terminal input first.",
  composing: "Finish IME composition first.",
  "unsafe-paste":
    "Could not paste. Content contains terminal sequences that cannot be safely sanitized; remove them and try again.",
};

export function useTerminalClipboard(
  connection: RefObject<ViewerConnection | null>,
  viewport: RefObject<HTMLDivElement | null>,
  {
    target,
    active,
    inputEnabled,
    pasteFromOutput = false,
    localFiles = false,
    onPasteFiles,
    report,
    reportImage,
  }: {
    target: string;
    active: boolean;
    inputEnabled: boolean;
    pasteFromOutput?: boolean;
    localFiles?: boolean;
    onPasteFiles?: TerminalFilePasteHandler | undefined;
    report: (message: string) => void;
    reportImage: (message: string) => void;
  },
) {
  const desktop = useDesktopBridge();
  const readLocalFiles = !!desktop && localFiles;
  const readUploadFiles = !!desktop && !localFiles && !!onPasteFiles;
  const explicitMode = readUploadFiles ? "upload" : readLocalFiles;
  const [hasSelection, setHasSelection] = useState(false);
  const clipboard = userTerminalClipboard(desktop);
  const latestPaste = useRef<AbortController | undefined>(undefined);

  function usable(
    viewer: ViewerConnection | null,
  ): viewer is ViewerConnection & { terminal: TerminalView } {
    return !!(
      viewer?.terminal &&
      !viewer.signal.aborted &&
      viewer.visible &&
      viewport.current?.isConnected &&
      !viewport.current.closest("[inert], [hidden]") &&
      !document.hidden &&
      document.hasFocus()
    );
  }

  // Implicit copy-on-select ignores clipboard write failures (e.g., non-HTTPS origins without navigator.clipboard or denied browser permissions); explicit copy still surfaces an actionable error.
  async function copy(text: string, mode: "explicit" | "implicit") {
    if (!clipboard) {
      if (mode === "explicit") report(clipboardFailure("copy", !!desktop, "unavailable"));
      return;
    }
    try {
      await clipboard.writeText(text);
    } catch {
      // Ignore rejected writes from implicit copy-on-select; report only explicit user copy attempts.
      if (mode === "explicit") report(clipboardFailure("copy", !!desktop, "failed"));
    }
  }

  async function paste(
    viewer: ViewerConnection & { terminal: TerminalView },
    read: () => Promise<TerminalClipboardContent>,
    forwardIfText?: KeyboardEvent,
  ) {
    viewer.cancelClipboard?.();
    const operation = new AbortController();
    latestPaste.current = operation;
    reportImage("");
    const { signal } = operation;
    const cancel = () => operation.abort();
    viewer.cancelClipboard = cancel;
    const { terminal, localVt: local, visibilityRevision, inputRevision } = viewer;
    const expectedControl = local?.controlSnapshot();
    const originMount = local?.captureMount();
    const originFocus = document.activeElement ?? undefined;
    const originViewport = viewport.current;
    const listen = { signal };
    viewer.signal.addEventListener("abort", cancel, listen);
    window.addEventListener("blur", cancel, listen);
    originFocus?.addEventListener("blur", cancel, listen);
    document.addEventListener(
      "visibilitychange",
      () => {
        if (document.hidden) cancel();
      },
      listen,
    );
    document.addEventListener(
      "focusin",
      (event) => {
        if (
          event.target instanceof Node &&
          event.target !== originFocus &&
          event.target !== document.body &&
          !viewport.current?.contains(event.target)
        )
          cancel();
      },
      listen,
    );

    function current() {
      const control = local?.controlSnapshot();
      return (
        !signal.aborted &&
        connection.current === viewer &&
        usable(viewer) &&
        viewer.terminal === terminal &&
        viewer.visibilityRevision === visibilityRevision &&
        viewer.inputRevision === inputRevision &&
        viewer.localVt === local &&
        (!originMount || originMount()) &&
        control?.epoch === expectedControl?.epoch &&
        control?.owner === expectedControl?.owner &&
        isShortcutTarget("paste", target) &&
        document.activeElement === originFocus
      );
    }
    function ownsFeedback() {
      return (
        latestPaste.current === operation &&
        (!connection.current || connection.current === viewer) &&
        viewer.visible &&
        viewer.visibilityRevision === visibilityRevision &&
        originViewport?.isConnected &&
        viewport.current === originViewport &&
        !originViewport.closest("[inert], [hidden]")
      );
    }
    function release() {
      if (viewer.cancelClipboard === cancel) delete viewer.cancelClipboard;
      cancel();
    }
    let image = false;
    try {
      const content = await read();
      if (!current()) return;
      if (typeof content === "string") {
        release();
        if (!forwardIfText) terminal.paste(content);
        else terminal.tapKey(forwardIfText);
        return;
      }
      if (!(content instanceof Blob)) {
        if (content.kind === "file-selection") {
          if (
            !onPasteFiles ||
            terminal.pasteBlocked ||
            viewer.localVt !== local ||
            !originMount?.()
          )
            return;
          // The upload binding owns cancellation after the clipboard read completes.
          release();
          onPasteFiles(
            content.items,
            local && {
              getControlSnapshot: () => local.controlSnapshot(),
              bindFileUpload: (expected, signal) =>
                local.bindFileUpload(expected, signal, originFocus),
            },
            expectedControl,
          );
          return;
        }
        const paths = readLocalFiles && formatLocalFileDrop(content.paths);
        if (!paths || !local || viewer.localVt !== local || !expectedControl || !originMount?.()) {
          reportImage("Could not insert paths into the terminal.");
          return;
        }
        if (terminal.pasteBlocked || expectedControl.owner === "other") return;
        release();
        const binding = local.bindFileUpload(expectedControl, viewer.signal, originFocus);
        if (!binding) {
          const control = local.controlSnapshot();
          reportImage(
            control.owner === "other"
              ? `${holderDisplayName(control.holder) ?? "Another device"} just took control. Nothing was sent.`
              : "Could not insert paths into the terminal.",
          );
          return;
        }
        try {
          const result = await binding.insert(paths);
          if (!ownsFeedback()) return;
          if (result.status === "unknown")
            reportImage("Insert outcome unknown. Check the terminal before retrying.");
          else if (result.status === "aborted") {
            const control = binding.getControlSnapshot();
            reportImage(
              control.owner === "other"
                ? `${holderDisplayName(control.holder) ?? "Another device"} just took control. Nothing was sent.`
                : "Could not insert paths into the terminal.",
            );
          }
        } finally {
          binding.dispose();
        }
        return;
      }
      image = true;
      if (!local) {
        reportImage(terminalImageNotice.unavailable);
        return;
      }
      if (!viewport.current || !current() || terminal.pasteBlocked) {
        reportImage(terminalImageNotice.changed);
        return;
      }
      // Images are sent over the data channel for Host daemon to write to disk, and the path is written under the control generation (SIGO-288, ADR-0027).
      const result = await local.pasteImage(
        content,
        terminal.pasteMode === "bracketed",
        signal,
        current,
      );
      if (!ownsFeedback()) return;
      if (result === "written") reportImage("");
      else if (!signal.aborted) reportImage(terminalImageNotice.unsent);
    } catch (error) {
      if (signal.aborted || !ownsFeedback()) return;
      if (error instanceof ImagePasteFailure) reportImage(error.message);
      else if (image) reportImage(terminalImageNotice.failed);
      else report(clipboardFailure("paste", !!desktop, "failed"));
    } finally {
      release();
    }
  }

  const pasteBlock: TerminalPasteBlock | undefined = !inputEnabled ? "inactive" : undefined;
  useShortcut(
    "copy",
    () => {
      const viewer = connection.current;
      if (!usable(viewer) || viewer.terminal.isComposing()) return false;
      const text = viewer.terminal.getSelection();
      if (!text) return false;
      void copy(text, "explicit");
    },
    {
      registered: active,
      available: hasSelection,
      availableNow: () => !!connection.current?.terminal?.getSelection(),
      target,
      viewport,
      unavailableReason: "Select terminal text first.",
    },
  );
  useShortcut(
    "paste",
    () => {
      const viewer = connection.current;
      if (!usable(viewer) || viewer.terminal.pasteBlocked) return false;
      if (!clipboard) {
        report(clipboardFailure("paste", !!desktop, "unavailable"));
        return;
      }
      void paste(viewer, () => clipboard.read(explicitMode));
    },
    {
      registered: active,
      available: !pasteBlock,
      availableNow: () => {
        const viewer = connection.current;
        return (
          usable(viewer) &&
          !viewer.terminal.pasteBlocked &&
          (viewer.terminal.hasFocus() ||
            (pasteFromOutput && document.activeElement === viewport.current))
        );
      },
      target,
      viewport,
      ...(pasteBlock && { unavailableReason: pasteReason[pasteBlock] }),
    },
  );

  function attach(view: TerminalView) {
    setHasSelection(!!view.getSelection());
    const stopPaste = view.on("pasteRejected", (reason) => {
      if (reason !== "empty") report(pasteReason[reason]);
    });
    const stopSelection = view.on("selection", (text) => {
      setHasSelection(!!text);
      const viewer = connection.current;
      if (
        text &&
        usable(viewer) &&
        viewer.terminal === view &&
        readTerminalAutoCopy(desktop ? "desktop" : "web")
      )
        void copy(text, "implicit");
    });
    const element = viewport.current;
    const events = new AbortController();
    const listen = { capture: true, signal: events.signal };
    // Plain Ctrl+V on Windows keeps text semantics; explicit terminal paste keys and menus can still paste images.
    let ctrlPasteKey: "handled" | undefined;
    if (desktop) {
      const windows = /Windows/.test(navigator.userAgent);
      element?.addEventListener(
        "keydown",
        (event) => {
          ctrlPasteKey = undefined;
          if (
            event.key.toLowerCase() !== "v" ||
            !event.ctrlKey ||
            event.shiftKey ||
            event.altKey ||
            event.metaKey
          )
            return;
          const viewer = connection.current;
          if (
            !usable(viewer) ||
            viewer.terminal !== view ||
            !view.hasFocus() ||
            !canRunShortcut(event)
          )
            return;
          ctrlPasteKey = "handled";
          event.preventDefault();
          event.stopPropagation();
          if (event.repeat) return;
          if (!clipboard) return report(clipboardFailure("paste", true, "unavailable"));
          void paste(viewer, () => clipboard.read(readLocalFiles), windows ? undefined : event);
        },
        listen,
      );
      const releaseKey = () => {
        ctrlPasteKey = undefined;
      };
      element?.addEventListener("keyup", releaseKey, listen);
      window.addEventListener("blur", releaseKey, listen);
    }
    element?.addEventListener(
      "paste",
      (event) => {
        const viewer = connection.current;
        const output = pasteFromOutput && document.activeElement === element;
        if (!usable(viewer) || viewer.terminal !== view || (!view.hasFocus() && !output)) return;
        const key = ctrlPasteKey;
        ctrlPasteKey = undefined;
        if (desktop && (consumeNativePaste(event) || key === "handled")) {
          event.preventDefault();
          event.stopPropagation();
          return;
        }
        const text = event.clipboardData?.getData("text/plain") ?? "";
        const image = clipboardEventImage(event.clipboardData);
        // Desktop native events may only include text; copied file references are read from Electron's system clipboard.
        const readNative =
          !!desktop && !!clipboard && event.isTrusted && (!image || explicitMode !== false);
        if (!image && !readNative && (!output || !text)) return;
        event.preventDefault();
        event.stopPropagation();
        if (view.pasteBlocked) return report(pasteReason[view.pasteBlocked]);
        void paste(viewer, async () => {
          if (!readNative) return image ?? text;
          const content = await clipboard.read(explicitMode).catch((error: unknown) => {
            if (readUploadFiles && image) return image;
            throw error;
          });
          return typeof content === "string" && image ? image : content;
        });
      },
      listen,
    );
    return () => {
      events.abort();
      const viewer = connection.current;
      if (viewer?.terminal === view) viewer.cancelClipboard?.();
      stopPaste();
      stopSelection();
    };
  }

  return attach;
}
