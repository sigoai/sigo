import { useStore } from "@sigo/state/react";

import type { FilePeekTarget } from "../files/file-peek-state.ts";
import type { useWindowScene } from "./window-scene.ts";
import type { useWorkbenchStores, WorkbenchPeekState } from "./workbench-stores.tsx";

// File peek sheet state for the workbench frame: open from a file target, close with focus restore.

export function useFilePeek(
  chromeStore: ReturnType<typeof useWorkbenchStores>["chromeStore"],
  windowScene: ReturnType<typeof useWindowScene>,
) {
  const peekState = useStore(chromeStore, ({ peek }) => peek);
  function setPeekState(
    next: WorkbenchPeekState | ((current: WorkbenchPeekState) => WorkbenchPeekState),
  ) {
    chromeStore.setState((state) => {
      const peek = typeof next === "function" ? next(state.peek) : next;
      return peek === state.peek ? state : { peek };
    });
  }
  const target = peekState.target?.kind === "file" ? peekState.target.target : null;
  function open(target: FilePeekTarget): void {
    if (windowScene.snapshot().request?.intent.openInPlace) windowScene.cancel();
    setPeekState({ target: { kind: "file", target }, restoreFocus: true });
  }
  function close(restoreFocus = true): void {
    setPeekState((current) =>
      current.target?.kind === "file" ? { target: null, restoreFocus } : current,
    );
  }
  return {
    peekState,
    setPeekState,
    filePeekTarget: target,
    openFilePeek: open,
    closeFilePeek: close,
  };
}
