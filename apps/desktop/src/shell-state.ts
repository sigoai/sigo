import { COMMANDS_PACKAGE } from "@sigo/commands";
import { BRAND_ACCENT } from "@sigo/design-tokens";
import { TERMINAL_EDIT_SHORTCUTS } from "@sigo/keymap";

export interface ShellMetadata {
  readonly commandsPackage: string;
  readonly accentToken: string;
  readonly editShortcutCount: number;
}

export function desktopShellMetadata(): ShellMetadata {
  return {
    commandsPackage: COMMANDS_PACKAGE,
    accentToken: BRAND_ACCENT.light,
    editShortcutCount: TERMINAL_EDIT_SHORTCUTS.length,
  };
}
