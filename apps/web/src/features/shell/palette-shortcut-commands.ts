import { createCommandRegistry, type PaletteItem } from "@sigo/commands";
import { isPaletteEntry, isShortcutId, type ShortcutId } from "@sigo/keymap";

import { presentCommands } from "../keyboard/command-presentation.ts";
import {
  isTabOrPaneCommand,
  SHORTCUT_COMMAND_LIST,
  type CommandHandlerState,
  type ShortcutCommandContext,
} from "../keyboard/shortcut-commands.ts";
import type { ShortcutConfiguration } from "../keyboard/shortcut-configuration.ts";
import { useShortcutConfiguration, useShortcutTargets } from "../keyboard/shortcut-hooks.ts";
import { reachesPanes } from "../keyboard/shortcut-matching.ts";
import { terminalCommandScope } from "../keyboard/shortcut-registry.ts";

const REGISTRY = createCommandRegistry<ShortcutCommandContext>(SHORTCUT_COMMAND_LIST);

/** The Commands that have a handler on this page, each with its key. */
export function shortcutPaletteItems(
  handler: (id: ShortcutId) => CommandHandlerState | undefined,
  configuration: ShortcutConfiguration,
): PaletteItem[] {
  const { platform, terminalExit } = configuration.environment;
  return presentCommands(
    REGISTRY,
    { platform: platform === "other" ? "linux" : platform, handler },
    { configuration, host: false, terminalExit },
  ).flatMap(({ id, label, target, unavailable, bindings }) => {
    if (!isShortcutId(id) || isPaletteEntry(id) || !handler(id)) return [];
    // Eight rows about tabs that are not there help nobody.
    if (unavailable !== undefined && id.startsWith("select-tab-")) return [];
    const subtitle = unavailable ?? target;
    return [
      {
        ref: { kind: "command" as const, commandId: id },
        title: label,
        ...(subtitle && { subtitle }),
        accessories: {
          shortcut: bindings.slice(0, 1),
          ...(unavailable !== undefined && { unavailable }),
        },
        searchTerms: [id],
        primaryCommand: id,
        enterable: false,
      },
    ];
  });
}

/** The same for the terminal that had the keyboard when the palette opened. */
export function useShortcutPaletteItems(focus: HTMLElement | null): PaletteItem[] {
  const targets = useShortcutTargets();
  const configuration = useShortcutConfiguration();
  const terminal = terminalCommandScope(focus);
  const panes = reachesPanes(focus);
  return shortcutPaletteItems(
    (id) => (panes || !isTabOrPaneCommand(id) ? (terminal?.get(id) ?? targets.get(id)) : undefined),
    configuration,
  );
}
