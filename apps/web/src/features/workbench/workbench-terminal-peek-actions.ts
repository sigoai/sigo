import { sameTerminalReference, type TerminalReference } from "@sigo/terminals/contract";
import type { useRouter } from "@tanstack/react-router";

import type { useFocusedTerminal } from "./focused-terminal.ts";
import type { usePeekFocusRestore } from "./peek/use-peek-focus-restore.ts";
import type { useFilePeek } from "./workbench-frame-file-peek-state.ts";
import { peekSceneKey } from "./workbench-frame-route.ts";
import { workbenchPosition } from "./workbench-position.ts";
import type { WorkbenchStores } from "./workbench-stores.tsx";

export function workbenchTerminalPeekActions({
  router,
  stores,
  terminalPeek,
  focusedTerminal,
  terminalPeekFocus,
  setPeekState,
}: Pick<ReturnType<typeof useFilePeek>, "setPeekState"> & {
  router: ReturnType<typeof useRouter>;
  stores: WorkbenchStores;
  terminalPeek: TerminalReference | null;
  focusedTerminal: ReturnType<typeof useFocusedTerminal>;
  terminalPeekFocus: ReturnType<typeof usePeekFocusRestore>;
}) {
  function openTerminalPeek(reference: TerminalReference): boolean {
    const location = router.parseLocation(router.history.location);
    const [, params, route] = router.getMatchedRoutes(location.pathname);
    if (
      reference.environmentId !== params.environmentId ||
      route?.id !== "/computers/$environmentId"
    )
      return false;
    if (terminalPeek && sameTerminalReference(terminalPeek, reference)) {
      const sheet = stores.attachments.root?.querySelector<HTMLElement>(".terminal-peek");
      const input = sheet?.querySelector<HTMLElement>(".terminal-viewport textarea:not(:disabled)");
      (input ?? sheet)?.focus({ preventScroll: true });
      return true;
    }
    const position = workbenchPosition(stores);
    if (
      !terminalPeek &&
      focusedTerminal &&
      position?.environmentId === reference.environmentId &&
      focusedTerminal.environmentId === position.environmentId &&
      focusedTerminal.coreId === position.coreId &&
      focusedTerminal.paneId &&
      focusedTerminal.paneId === position.paneId
    ) {
      terminalPeekFocus.rememberFocusTarget({
        environmentId: focusedTerminal.environmentId,
        coreId: focusedTerminal.coreId,
        terminalId: focusedTerminal.address,
        paneId: focusedTerminal.paneId,
      });
    }
    setPeekState({
      target: { kind: "terminal", reference },
      restoreFocus: true,
      location: peekSceneKey(location),
    });
    return true;
  }

  function closeTerminalPeek(restoreFocus = true, expected?: TerminalReference): void {
    setPeekState((current) =>
      current.target?.kind === "terminal" &&
      (!expected || sameTerminalReference(current.target.reference, expected))
        ? { target: null, restoreFocus }
        : current,
    );
  }

  return { openTerminalPeek, closeTerminalPeek };
}
