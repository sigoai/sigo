import type { EnvironmentProjectionState } from "@sigo/environment/contract";
import { formatTerminalId, type TerminalReference } from "@sigo/terminals/contract";

import { findMachineForCore } from "./environment/connection-scope.ts";
import type { ChoiceOption } from "./ui/index.ts";

export type TerminalView = "terminal" | "chat";

export type TerminalToolKey = "read" | "history" | "copy-id" | "copy";

/** Wait for the core directory when a bare address could refer to a Remote machine. */
export function terminalToolId(
  { terminalId: address, coreId }: TerminalReference,
  projection: EnvironmentProjectionState | undefined,
): string | undefined {
  const machine = findMachineForCore(projection, coreId);
  if (
    machine ||
    address.includes("/") ||
    projection?.directory.cores.some((core) => core.coreId === coreId)
  ) {
    return formatTerminalId(address, machine?.name);
  }
  return undefined;
}

/** Keep copy actions available while the terminal frame is connecting or failed. */
export function terminalToolOptions({
  canRead,
  canToggleHistory,
  historyOn,
  terminalId,
}: {
  readonly canRead: boolean;
  readonly canToggleHistory: boolean;
  readonly historyOn: boolean;
  readonly terminalId?: string | undefined;
}): ChoiceOption<TerminalToolKey>[] {
  const options: ChoiceOption<TerminalToolKey>[] = [];
  if (canRead) options.push({ value: "read", label: "Read screen text" });
  if (canToggleHistory) {
    options.push({
      value: "history",
      label: historyOn ? "Pan current view" : "Scroll terminal history",
    });
  }

  const separatorBefore = options.length > 0;
  if (terminalId !== undefined) {
    options.push({
      value: "copy-id",
      label: "Copy terminal ID",
      detail: terminalId,
      icon: "copy-outline",
      ...(separatorBefore && { separatorBefore }),
    });
  }
  options.push({
    value: "copy",
    label: "Copy terminal link",
    icon: "link-outline",
    ...(terminalId === undefined && separatorBefore && { separatorBefore }),
  });
  return options;
}

/** Menu info footer: always shows address and core; adds working directory when known. */
export function terminalToolInfo({
  address,
  coreId,
  folder,
  computer,
}: {
  readonly address: string;
  readonly coreId: string;
  readonly folder: string | undefined;
  readonly computer: string | undefined;
}): string {
  const lines = [`Terminal ${address} · core ${coreId}`];
  if (folder) lines.push(`Working directory ${folder}${computer ? ` · ${computer}` : ""}`);
  return lines.join("\n");
}
