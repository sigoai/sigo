import { terminalPalette, type TerminalPalette } from "@sigo/design-tokens";
import { useStore } from "@sigo/state/react";

import { terminalSchemeStore } from "../../storage/preferences-storage.ts";
import { useResolvedTheme } from "./themeState.ts";

/** Active terminal color palette, combining the device-local terminal scheme with the resolved app appearance. */
export function useTerminalPalette(): TerminalPalette {
  const scheme = useStore(terminalSchemeStore, (value) => value);
  const theme = useResolvedTheme();
  return terminalPalette(scheme, theme);
}
