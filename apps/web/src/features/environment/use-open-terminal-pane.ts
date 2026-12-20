import type { TerminalReference } from "@sigo/terminals/contract";

import { toast } from "../../ui/index.ts";
import { useDesktopHost } from "../desktop-host/use-desktop-host.ts";

/**
 * Opens a Terminal pane in the Sigo Desktop app (ADR-0087 §6):
 * - Inside a native Desktop Web surface (`host: "desktop"`), sends an `OpenTerminalPane` bridge intent.
 * - In a standalone browser, notifies the user that terminals open in the Sigo Desktop app.
 */
export function useOpenTerminalPane() {
  const desktopHost = useDesktopHost();
  return (reference: TerminalReference, onOpen?: () => void) => {
    if (desktopHost) {
      desktopHost.openTerminalPane({
        environmentId: reference.environmentId,
        coreId: reference.coreId,
        terminalId: reference.terminalId,
      });
      onOpen?.();
      return;
    }
    toast.info("Open this terminal in the Sigo Desktop app.");
    onOpen?.();
  };
}
