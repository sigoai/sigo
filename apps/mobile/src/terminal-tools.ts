import type { ChatSetting } from "@sigo/daemon-protocol";
import type { EnvironmentProjectionState } from "@sigo/environment/contract";
import { formatTerminalId, type TerminalReference } from "@sigo/terminals/contract";

import { findMachineForCore } from "./environment/connection-scope.ts";
import type { ChoiceOption } from "./ui/index.ts";

export type TerminalView = "terminal" | "chat";

export type TerminalToolKey = "read" | "history" | "copy-id" | "copy";

/** Short summary for the `Model and limits` row subtitle in More (e.g. `Opus 5.6 · High`). */
export function chatSettingsSummary(settings: readonly ChatSetting[]): string | undefined {
  const byId = new Map(settings.map((item) => [item.id, item.waiting || item.value]));
  const picked = [byId.get("model"), byId.get("effort")].filter(
    (value): value is string => value !== undefined && value !== "",
  );
  const values =
    picked.length > 0
      ? picked
      : settings.map((item) => item.waiting || item.value).filter((value) => value !== "");
  return values.length > 0 ? values.join(" \u00b7 ") : undefined;
}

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

  options.push({
    value: "copy",
    label: "Copy link",
    icon: "link-outline",
    ...(options.length > 0 && { separatorBefore: true }),
  });
  if (terminalId !== undefined) {
    options.push({
      value: "copy-id",
      label: "Copy ID for an agent",
      detail: terminalId,
      icon: "copy-outline",
    });
  }
  return options;
}
