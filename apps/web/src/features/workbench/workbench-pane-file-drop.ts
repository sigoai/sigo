import type { DragEvent } from "react";
import { useRef, useState } from "react";

import { toast } from "../../ui/index.ts";
import type { DesktopWorkbench } from "../desktop/desktop-workbench.ts";
import { insertDesktopFileDrop } from "../files/desktop-file-drop.ts";
import {
  endFilesRailDrag,
  hasFilesRailDragData,
  readFilesRailDropPayload,
} from "../files/files-drag.ts";
import { sendTextToTerminalTarget } from "../files/files-send-to-terminal.ts";
import { containsFilePathControlCharacter } from "../files/local-file-drop.ts";
import { readTerminalUploadDrop, type TerminalUploadItem } from "../files/terminal-file-upload.ts";
import type { useTerminalFileUpload } from "../files/use-terminal-file-upload.ts";
import {
  getTerminalPaneTarget,
  terminalTargetKey,
  type TerminalPaneTargetHandle,
} from "./terminal-pane-targets.ts";
import type { TerminalControlSnapshot } from "./terminal-session-types.ts";
import type { WorkbenchStores } from "./workbench-stores.tsx";

// File drag-and-drop for one terminal Pane: rail payloads insert a path, local desktop files insert native
// paths, and remote panes upload; observers only see an insert hint and never send input.

type FileDropKind = "rail" | "local" | "upload" | "observing";

interface PaneFileDropOptions {
  readonly live: boolean;
  readonly stores: WorkbenchStores;
  readonly reference: { environmentId: string; coreId: string; terminalId: string };
  readonly terminalView: "terminal" | "chat";
  readonly activeFilesDrag: {
    readonly relativePath: string;
  } | null;
  readonly getPathForFile: ((file: File) => string) | undefined;
  readonly desktopBridge: DesktopWorkbench | undefined;
  readonly fileUpload: ReturnType<typeof useTerminalFileUpload>;
  readonly computerName: string;
  readonly title: string;
  readonly onFocus: () => void;
}

export function usePaneFileDrop(options: PaneFileDropOptions) {
  const { live, stores, reference, fileUpload, title } = options;
  const [fileDropOver, setFileDropOver] = useState<FileDropKind | null>(null);
  const dragDepthRef = useRef(0);
  const fileDragTarget = useRef<
    | {
        handle: TerminalPaneTargetHandle;
        control: TerminalControlSnapshot;
        attached: (() => boolean) | undefined;
      }
    | undefined
  >(undefined);

  const railDrop = live && fileDropOver === "rail" ? options.activeFilesDrag : null;
  const showingFileDropOverlay =
    Boolean(railDrop) ||
    (live &&
      options.terminalView === "terminal" &&
      fileDropOver !== null &&
      fileDropOver !== "rail");

  function fileDragKind(dataTransfer: DataTransfer): "rail" | "local" | "upload" | undefined {
    if (!live) return undefined;
    if (hasFilesRailDragData(stores, dataTransfer)) return "rail";
    if (options.terminalView === "terminal" && dataTransfer.types.includes("Files"))
      return options.getPathForFile ? "local" : "upload";
    return undefined;
  }

  function showFileDrag(kind: "rail" | "local" | "upload", dataTransfer: DataTransfer): void {
    const handle = kind === "rail" ? undefined : getTerminalPaneTarget(stores, reference);
    const control = handle?.getControlSnapshot();
    if (!fileDragTarget.current && handle && control)
      fileDragTarget.current = { handle, control, attached: handle.captureAttachment?.() };
    const observing =
      kind !== "rail" &&
      (control?.owner === "other" || fileDragTarget.current?.control.owner === "other");
    dataTransfer.dropEffect = observing ? "none" : "copy";
    setFileDropOver(observing ? "observing" : kind);
  }

  function resetFileDrag(): void {
    dragDepthRef.current = 0;
    fileDragTarget.current = undefined;
    setFileDropOver(null);
  }

  function startFileUpload(
    items: readonly TerminalUploadItem[],
    handle: TerminalPaneTargetHandle | undefined,
    expected: TerminalControlSnapshot | undefined,
  ) {
    fileUpload.start(items, handle, expected, options.computerName, () => {
      options.onFocus();
      handle?.focus();
    });
  }

  function sendDroppedPath(
    handle: TerminalPaneTargetHandle | undefined,
    text: string,
    expectedControl: TerminalControlSnapshot | undefined,
  ): void {
    if (!handle) {
      toast.error(`Could not insert path into ${title}.`);
      return;
    }
    void sendTextToTerminalTarget(handle, text, {
      ...(expectedControl && { expectedControl }),
    }).then((outcome) => {
      if (outcome.status === "sent") {
        options.onFocus();
        handle.focus();
      } else if (outcome.status === "aborted" && outcome.reason === "taken_over") {
        const who = outcome.holderName ?? "Another device";
        toast.error(`${who} just took control of ${title}. Nothing was sent.`);
      } else if (outcome.status === "unknown") {
        toast.error("Insert outcome unknown. Check the terminal before retrying.");
      } else {
        toast.error(`Could not insert path into ${title}.`);
      }
    });
  }

  function handleFileDrop(event: DragEvent<HTMLElement>): void {
    const dragTarget = fileDragTarget.current;
    resetFileDrag();
    if (!live) return;
    const handle = getTerminalPaneTarget(stores, reference);
    const payload = readFilesRailDropPayload(stores, event.dataTransfer);
    if (payload) {
      event.preventDefault();
      endFilesRailDrag(stores);
      sendDroppedPath(
        handle,
        payload.relativePath,
        payload.controlSnapshots.get(terminalTargetKey(reference)),
      );
      return;
    }
    if (options.terminalView !== "terminal" || !event.dataTransfer.types.includes("Files")) return;
    event.preventDefault();
    if (dragTarget && (dragTarget.handle !== handle || dragTarget.attached?.() === false)) {
      toast.error("File drop unavailable");
      return;
    }
    const expectedControl = dragTarget?.control ?? handle?.getControlSnapshot();
    if (!fileUpload.canStart()) return;
    const items = readTerminalUploadDrop(event.dataTransfer);
    if (!options.getPathForFile) {
      startFileUpload(items, handle, expectedControl);
      return;
    }
    if (expectedControl?.owner === "other") return;
    try {
      const files = Array.from(event.dataTransfer.files);
      const paths = files.map(options.getPathForFile);
      if (
        paths.some(containsFilePathControlCharacter) ||
        files.some((file) => containsFilePathControlCharacter(file.name))
      ) {
        toast.error("File drop unavailable");
        return;
      }
      if (paths.length && paths.every((path) => path === "")) {
        startFileUpload(items, handle, expectedControl);
        return;
      }
      void insertDesktopFileDrop({
        files,
        paths,
        handle,
        expected: expectedControl,
        title,
        focus: () => {
          options.onFocus();
          handle?.focus();
        },
        stageScreenshot: (file, request) =>
          options.desktopBridge?.files?.stageScreenshot?.(file, reference, request),
        cancelScreenshot: (request) => options.desktopBridge?.files?.cancelScreenshot?.(request),
      });
    } catch {
      // The native bridge can reject a File without a supported backing object.
      toast.error("File drop unavailable");
    }
  }

  return {
    fileDropOver,
    railDrop,
    showingFileDropOverlay,
    startFileUpload,
    handlers: {
      onDragEnter(event: DragEvent<HTMLElement>): void {
        const kind = fileDragKind(event.dataTransfer);
        if (!kind) return;
        event.preventDefault();
        dragDepthRef.current += 1;
        showFileDrag(kind, event.dataTransfer);
      },
      onDragOver(event: DragEvent<HTMLElement>): void {
        const kind = fileDragKind(event.dataTransfer);
        if (!kind) return;
        event.preventDefault();
        showFileDrag(kind, event.dataTransfer);
      },
      onDragLeave(): void {
        dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
        if (dragDepthRef.current === 0) resetFileDrag();
      },
      onDrop: handleFileDrop,
    },
  };
}
