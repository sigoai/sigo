// Actions and info rows for the terminal "More" menu (pure functions, React-free): consolidates
// reading screen text, panning/scrolling history, copying the link, and returning to Spaces;
// address, core, and working directory remain as menu info.

export type TerminalToolKey = "read" | "history" | "copy" | "spaces";

export interface TerminalToolOption {
  readonly value: TerminalToolKey;
  readonly label: string;
}

/** Currently available terminal tools: omits screen read and history while connecting or failed, while keeping address, core, and copy. */
export function terminalToolOptions({
  canRead,
  canToggleHistory,
  historyOn,
  canGoSpaces,
}: {
  readonly canRead: boolean;
  readonly canToggleHistory: boolean;
  readonly historyOn: boolean;
  readonly canGoSpaces: boolean;
}): TerminalToolOption[] {
  return [
    ...(canRead ? [{ value: "read" as const, label: "Read screen text" }] : []),
    ...(canToggleHistory
      ? [
          {
            value: "history" as const,
            label: historyOn ? "Pan current view" : "Scroll terminal history",
          },
        ]
      : []),
    { value: "copy", label: "Copy terminal link" },
    ...(canGoSpaces ? [{ value: "spaces" as const, label: "Back to Projects" }] : []),
  ];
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
