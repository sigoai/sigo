import { type Accessor, cleanup } from "nsh";
import { SigoWebSurface } from "sigo-native";

import { registerComponentCommand } from "./command-handlers.ts";
import type { RightPanelInFront } from "./right-panel.ts";

/** Runs `toggle-files` and `toggle-right-panel`, never on what a page covers. */
export function useRightPanelCommands(
  panel: Accessor<RightPanelInFront>,
  toggleFiles: () => void,
): void {
  const files = () => {
    if (panel().surface === "files") toggleFiles();
    return true;
  };
  cleanup(registerComponentCommand("toggle-files", files));
  cleanup(
    registerComponentCommand("toggle-right-panel", () => {
      // The page owns its panel and answers with the new state.
      if (panel().surface === "bot-home") SigoWebSurface.toggleRightPanel();
      return files();
    }),
  );
}
