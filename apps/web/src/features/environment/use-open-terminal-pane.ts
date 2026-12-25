import type { TerminalReference } from "@sigo/terminals/contract";
import { useNavigate } from "@tanstack/react-router";

import { useDesktopHost } from "../desktop-host/use-desktop-host.ts";
import { terminalRouteLink } from "./computer-links.ts";

/** Opens a terminal: in the Desktop window that hosts this page, otherwise on its page in this browser. */
export function useOpenTerminalPane() {
  const desktopHost = useDesktopHost();
  const navigate = useNavigate();
  return (reference: TerminalReference, onOpen?: () => void) => {
    const { environmentId, coreId, terminalId } = reference;
    if (desktopHost) desktopHost.openTerminalPane({ environmentId, coreId, terminalId });
    else void navigate(terminalRouteLink({ environmentId, coreId, terminalId }));
    onOpen?.();
  };
}
