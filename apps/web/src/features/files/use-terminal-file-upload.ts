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
  const current = useRef<AbortController | undefined>(undefined);
  useEffect(
    () => () => {
      const controller = current.current;
      current.current = undefined;
      controller?.abort();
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
    current.current?.abort();
    const controller = new AbortController();
    current.current = controller;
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
      if (current.current === controller) setState(next);
    }).finally(() => {
      binding.dispose();
      if (current.current === controller) current.current = undefined;
    });
  }

  return {
    state,
    start,
    cancel: () => {
      const controller = current.current;
      if (!controller) return;
      current.current = undefined;
      controller.abort();
      setState(fileUploadFailure("Upload canceled. No paths were inserted."));
    },
    close: () => setState(null),
  };
}
