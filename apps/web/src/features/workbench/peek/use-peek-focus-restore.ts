import type { TerminalReference } from "@sigo/terminals/contract";
import { useLayoutEffect, useRef } from "react";

import { focusTerminalPaneTarget } from "../terminal-pane-targets.ts";
import { focusWhenReady, focusScene } from "../window-scene.ts";

type FocusTarget = TerminalReference & { paneId?: string | undefined };

function restoreTerminalFocusSync(target: FocusTarget | undefined): void {
  if (target && !target.paneId && focusTerminalPaneTarget(target)) return;
  const preferredPaneId = target?.paneId;
  const targetPanel =
    document.querySelector<HTMLElement>(
      '.window-scene-slot[data-scene-role="active"] .workbench-layer:not([data-layer-hidden]) .workspace-tree:not([hidden])',
    ) ??
    document.querySelector<HTMLElement>(
      '.window-scene-slot[data-scene-role="active"] .workbench-layer:not([data-layer-hidden])',
    ) ??
    document.querySelector<HTMLElement>('.window-scene-slot[data-scene-role="active"]');
  if (!targetPanel) return;
  const preferred = preferredPaneId
    ? targetPanel.querySelector(`[data-layout-pane="${CSS.escape(preferredPaneId)}"]`)
    : null;
  if (preferred?.getClientRects().length && !preferred.closest("[hidden], [inert]")) {
    focusWhenReady(() => preferred, undefined);
  } else {
    focusScene(targetPanel);
  }
}

export function usePeekFocusRestore(open: boolean, restoreFocusOnClose = true) {
  const wasOpenRef = useRef(false);
  const preferredFocusTargetRef = useRef<FocusTarget>(undefined);
  const skipRestoreRef = useRef(false);

  useLayoutEffect(() => {
    if (wasOpenRef.current && !open) {
      const focusTarget = preferredFocusTargetRef.current;
      preferredFocusTargetRef.current = undefined;
      if (restoreFocusOnClose && !skipRestoreRef.current) restoreTerminalFocusSync(focusTarget);
      skipRestoreRef.current = false;
    }
    wasOpenRef.current = open;
  }, [open, restoreFocusOnClose]);

  return {
    rememberFocusTarget: (target: FocusTarget) => {
      preferredFocusTargetRef.current = target;
    },
    setCloseFocus: (restoreFocus: boolean, target?: FocusTarget | null) => {
      skipRestoreRef.current = !restoreFocus;
      if (target) preferredFocusTargetRef.current = target;
    },
  };
}
