import type { PaletteItem } from "@sigo/commands";

// Computer Palette items (ADR-0065, SIGO-739): pure projection of the computers this device holds current Access to.

/** Primary Command of a computer Palette item: show that computer's Spaces and Inbox in the sidebar. */
export const OPEN_COMPUTER_COMMAND = "open-computer";

export interface ComputerPaletteEntry {
  readonly environmentId: string;
  readonly name: string;
  /** The computer this client runs on. */
  readonly local: boolean;
  /** Last authorized snapshot of an offline computer. */
  readonly offline: boolean;
}

/** One item per computer; the subtitle says `This computer` (also searchable) or `Offline` when it applies. */
export function computerPaletteItems(computers: readonly ComputerPaletteEntry[]): PaletteItem[] {
  return computers.map(({ environmentId, name, local, offline }) => {
    const subtitle = offline ? "Offline" : local ? "This computer" : undefined;
    return {
      ref: { kind: "computer", environmentId },
      title: name,
      ...(subtitle && { subtitle }),
      ...(offline && { accessories: { offline: true } }),
      searchTerms: local ? ["This computer"] : [],
      primaryCommand: OPEN_COMPUTER_COMMAND,
      enterable: false,
    };
  });
}
