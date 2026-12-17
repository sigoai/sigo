import {
  formatTerminalId,
  type TerminalDirectory,
  type TerminalReference,
} from "@sigo/terminals/contract";

import { toast } from "../../ui/index.ts";
import type { DesktopWorkbench } from "../desktop/desktop-workbench.ts";
import { useDesktopBridge } from "../desktop/use-desktop-bridge.ts";
import { useShortcut } from "./shortcuts.ts";
import { userTerminalClipboard } from "./user-terminal-clipboard.ts";

export async function copyTerminalId(terminalId: string, desktop: DesktopWorkbench | undefined) {
  try {
    const clipboard = userTerminalClipboard(desktop);
    if (!clipboard) throw new Error("Clipboard unavailable");
    await clipboard.writeText(terminalId);
    toast.success("Terminal ID copied");
  } catch {
    toast.error("Could not copy terminal ID.");
  }
}

export function useCopyTerminalIdCommand(
  enabled: boolean,
  peek: TerminalReference | undefined,
  paneTerminalId: string | undefined,
  directory: TerminalDirectory | undefined,
) {
  const desktop = useDesktopBridge();
  const peekCore = peek && directory?.cores.find(({ coreId }) => coreId === peek.coreId);
  const terminalId = enabled
    ? peek
      ? formatTerminalId(peek.terminalId, peekCore?.machine?.name)
      : paneTerminalId
    : undefined;
  useShortcut(
    "copy-terminal-id",
    () => {
      if (!terminalId) return false;
      void copyTerminalId(terminalId, desktop);
    },
    {
      available: !!terminalId,
      ...(terminalId && { targetLabel: terminalId }),
    },
  );
}
