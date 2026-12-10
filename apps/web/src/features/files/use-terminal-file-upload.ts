import { useEffect, useRef, useState } from "react";

import type { TerminalControlSnapshot } from "../workbench/terminal-session-types.ts";
import {
  fileUploadFailure,
  uploadControlFailure,
  uploadFilesIntoTerminal,
  type TerminalFileUploadTarget,
  type TerminalUploadItem,
  type TerminalUploadState,
} from "./terminal-file-upload.ts";

export function useTerminalFileUpload() {
  const [state, setState] = useState<TerminalUploadState | null>(null);
  const current = useRef<
    | {
        controller: AbortController;
        phase: "starting" | "uploading" | "inserting" | "settled";
      }
    | undefined
  >(undefined);

  function canStart() {
    return current.current?.phase !== "inserting";
  }
  useEffect(
    () => () => {
      const operation = current.current;
      current.current = undefined;
      operation?.controller.abort();
    },
    [],
  );

  function start(
    items: readonly TerminalUploadItem[],
    target: TerminalFileUploadTarget | undefined,
    expected: TerminalControlSnapshot | undefined,
    computer: string,
    focus?: () => void,
  ) {
    if (!canStart()) return;
    current.current?.controller.abort();
    const controller = new AbortController();
    const operation: NonNullable<typeof current.current> = { controller, phase: "starting" };
    current.current = operation;
    const binding = expected && target?.bindFileUpload?.(expected, controller.signal);
    if (!binding) {
      current.current = undefined;
      setState(
        uploadControlFailure(target?.getControlSnapshot()) ??
          fileUploadFailure("Take control of the terminal to insert files."),
      );
      return;
    }
    focus?.();
    void uploadFilesIntoTerminal(items, computer, binding, (next) => {
      if (current.current !== operation) return;
      operation.phase =
        next.kind === "uploading" || next.kind === "inserting" ? next.kind : "settled";
      setState(next);
    }).finally(() => {
      binding.dispose();
      if (current.current === operation) current.current = undefined;
    });
  }

  return {
    state,
    start,
    canStart,
    cancel: () => {
      const operation = current.current;
      if (operation?.phase !== "uploading") return;
      current.current = undefined;
      operation.controller.abort();
      setState(fileUploadFailure("Upload canceled. No paths were inserted."));
    },
    close: () => setState(null),
  };
}
