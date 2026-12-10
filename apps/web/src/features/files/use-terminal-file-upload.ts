import { useEffect, useRef, useState } from "react";

import type { TerminalPaneTargetHandle } from "../workbench/terminal-pane-targets.ts";
import type { TerminalControlSnapshot } from "../workbench/terminal-session-types.ts";
import {
  fileUploadFailure,
  uploadControlFailure,
  uploadFilesIntoTerminal,
  type TerminalUploadItem,
  type TerminalUploadState,
} from "./terminal-file-upload.ts";

export function useTerminalFileUpload() {
  const [state, setState] = useState<TerminalUploadState | null>(null);
  const current = useRef<{ controller: AbortController; cancelable: boolean } | undefined>(
    undefined,
  );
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
    target: TerminalPaneTargetHandle | undefined,
    expected: TerminalControlSnapshot | undefined,
    computer: string,
    focus: () => void,
  ) {
    current.current?.controller.abort();
    const controller = new AbortController();
    const operation = { controller, cancelable: false };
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
    focus();
    void uploadFilesIntoTerminal(items, computer, binding, (next) => {
      if (current.current !== operation) return;
      operation.cancelable = next.kind === "uploading";
      setState(next);
    }).finally(() => {
      binding.dispose();
      if (current.current === operation) current.current = undefined;
    });
  }

  return {
    state,
    start,
    cancel: () => {
      const operation = current.current;
      if (!operation?.cancelable) return;
      current.current = undefined;
      operation.controller.abort();
      setState(fileUploadFailure("Upload canceled. No paths were inserted."));
    },
    close: () => setState(null),
  };
}
