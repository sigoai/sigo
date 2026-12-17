import { isNavigationShortcut, type ShortcutId } from "@sigo/keymap";

import { terminalCommandScope, type CapturedTerminalCommands } from "./shortcut-registry.ts";
import { captureTargetedShortcut, runShortcut, shortcutAvailableNow } from "./shortcuts.ts";
import type { WorkbenchStores } from "./workbench-stores.tsx";

// Running a keyboard Command chosen from the Command palette (ADR-0065): actions that move focus
// elsewhere dismiss the palette first, while plain closing keeps the palette's focus restoration.

export interface PaletteShortcutChoice {
  /** Workbench stores the chosen shortcut targets. */
  readonly stores: WorkbenchStores | undefined;
  /** Closes the palette, keeping focus for a follow-up that returns whether it ran. */
  readonly closeFor: (run?: () => boolean) => void;
  /** Closes the palette without a follow-up. */
  readonly onOpenChange: () => void;
  readonly terminalCommands?: CapturedTerminalCommands | undefined;
  readonly restoreFocus?: () => void;
}

export function choosePaletteShortcut(
  id: ShortcutId,
  { stores, closeFor, onOpenChange, terminalCommands, restoreFocus }: PaletteShortcutChoice,
): void {
  if (terminalCommands?.available.has(id) && restoreFocus) {
    closeFor(() => {
      restoreFocus();
      return (
        terminalCommandScope(document.activeElement, stores) === terminalCommands.scope &&
        runShortcut(id, stores)
      );
    });
    return;
  }
  if (
    id === "new-tab" ||
    id === "rename-tab" ||
    id === "rename-pane" ||
    id === "move-tab" ||
    id === "resize-split" ||
    id === "reopen-closed" ||
    id === "split-right" ||
    id === "split-down" ||
    id === "split-left" ||
    id === "split-up" ||
    isNavigationShortcut(id)
  ) {
    // Actions move focus to a target outside the palette, so tear down the focus trap first.
    const run = captureTargetedShortcut(id, stores);
    if (run) closeFor(run);
    return;
  }
  if (id === "toggle-scratch") {
    // Tear down the palette focus trap before toggling Scratch so opening focuses Scratch and closing returns focus to the prior pane.
    if (shortcutAvailableNow(id)) closeFor(() => runShortcut(id, stores));
    return;
  }
  if (!runShortcut(id, stores)) return;
  // Settings moves focus into its own dialog.
  if (id === "settings" || id === "keyboard-settings") closeFor();
  else onOpenChange();
}
