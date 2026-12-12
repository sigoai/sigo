import type { ItemAction, PaletteResult } from "@sigo/commands";

import type { PresentedAction } from "./use-action-presentation.ts";

// Rows of the action panel (DeskPalette `actions`, SIGO-741): the selected item's Commands from the registry. A Command
// row's own Command has no subject, so the panel lists it first under its own title, run with Enter.

const ENTER = { macos: ["Enter"], windows: ["Enter"], linux: ["Enter"] } as const;

/**
 * Action panel rows for `result`: its item Commands (`listed`), headed by the Command itself when the row is a
 * Command (`command` is its presentation, absent for other rows).
 */
export function panelActions(
  result: PaletteResult,
  listed: ItemAction[],
  command: PresentedAction | undefined,
): ItemAction[] {
  if (result.item.ref.kind !== "command" || !command) return listed;
  const reason = result.item.accessories?.unavailable;
  return [
    {
      id: command.id,
      title: command.label,
      bindings: ENTER,
      availability: reason ? { available: false, reason } : { available: true },
    },
    ...listed,
  ];
}
