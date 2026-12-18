import type { TerminalReference } from "@sigo/terminals/contract";
import { useLayoutEffect, useRef } from "react";

import { withPassiveFocus } from "../local-vt/local-vt-link.ts";
import { focusTerminalPaneTarget } from "../terminal-pane-targets.ts";
import { focusWhenReady, focusScene } from "../window-scene.ts";
import { useWorkbenchStores, type WorkbenchStores } from "../workbench-stores.tsx";

type FocusTarget =
  | (TerminalReference & { paneId?: string | undefined })
  | { paneId: string; environmentId?: undefined; coreId?: undefined; terminalId?: undefined };

function restoreTerminalFocusSync(stores: WorkbenchStores, target: FocusTarget | undefined): void {
  if (
    target &&
    !target.paneId &&
    target.terminalId !== undefined &&
    withPassiveFocus(() => focusTerminalPaneTarget(stores, target))
  )
    return;
  const preferredPaneId = target?.paneId;
  const root = stores.attachments.root;
  if (!root) return;
  const targetPanel =
    root.querySelector<HTMLElement>(
      '.window-scene-slot[data-scene-role="active"] .workbench-layer:not([data-layer-hidden]) .workbench-tree:not([hidden])',
    ) ??
    root.querySelector<HTMLElement>(
      '.window-scene-slot[data-scene-role="active"] .workbench-layer:not([data-layer-hidden])',
    ) ??
    root.querySelector<HTMLElement>('.window-scene-slot[data-scene-role="active"]');
  if (!targetPanel) return;
  const preferred = preferredPaneId
    ? targetPanel.querySelector(`[data-layout-pane="${CSS.escape(preferredPaneId)}"]`)
    : null;
  if (preferred?.getClientRects().length && !preferred.closest("[hidden], [inert]")) {
    focusWhenReady(() => preferred, undefined, { passive: true });
  } else {
    focusScene(targetPanel, undefined, { passive: true });
  }
}

export function usePeekFocusRestore(open: boolean, restoreFocusOnClose = true) {
  const stores = useWorkbenchStores();
  const wasOpenRef = useRef(false);
  const preferredFocusTargetRef = useRef<FocusTarget>(undefined);
  const skipRestoreRef = useRef(false);

  useLayoutEffect(() => {
    if (wasOpenRef.current && !open) {
      const focusTarget = preferredFocusTargetRef.current;
      preferredFocusTargetRef.current = undefined;
      if (restoreFocusOnClose && !skipRestoreRef.current)
        restoreTerminalFocusSync(stores, focusTarget);
      skipRestoreRef.current = false;
    }
    wasOpenRef.current = open;
  }, [open, restoreFocusOnClose, stores]);

  return {
    rememberFocusTarget: (target: FocusTarget | undefined) => {
      preferredFocusTargetRef.current = target;
    },
    setCloseFocus: (restoreFocus: boolean, target?: FocusTarget | null) => {
      skipRestoreRef.current = !restoreFocus;
      if (target) preferredFocusTargetRef.current = target;
    },
  };
}
