import { SigoLayout } from "sigo-native";

import { toast } from "../ui/index.ts";

/** Copies a terminal ID to the clipboard: `terminalId` as given, or that of the terminal in front. */
export function copyTerminalId(terminalId?: string): void {
  const intent = {
    type: "copyTerminalId" as const,
    ...(terminalId !== undefined && { terminalId }),
  };
  void SigoLayout.dispatch(intent).then(
    () => toast({ title: "Terminal ID copied" }),
    () => toast({ title: "Could not copy the terminal ID. Try again.", tone: "danger" }),
  );
}
