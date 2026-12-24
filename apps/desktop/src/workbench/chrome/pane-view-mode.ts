import { type Accessor, computed, signal } from "nsh";
import { type ChatViewModesSnapshot, SigoChat } from "sigo-native";

import { type PaneViewMode, parseViewModeMap } from "../../chat/index.ts";

/** Terminal or Chat: what was chosen for the pane, else for its terminal, else the terminal. */
export function usePaneViewMode(
  paneId: string,
  terminalId: Accessor<string>,
  chatAvailable: Accessor<boolean>,
): Accessor<PaneViewMode> {
  const live = signal<Accessor<ChatViewModesSnapshot> | undefined>(undefined);
  void SigoChat.viewModes()
    .then((modes) => live.set(modes))
    .catch(() => {
      // Standalone fixtures may not boot SigoChat; default to terminal mode.
    });
  return computed(() => {
    const modes = live()?.();
    if (!chatAvailable() || !modes) return "terminal";
    return (
      parseViewModeMap(modes.paneModesJson)[paneId] ??
      parseViewModeMap(modes.terminalPrefsJson)[terminalId()] ??
      "terminal"
    );
  });
}
