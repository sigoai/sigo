import type { Scope } from "@sigo/commands";
import { createContext, use } from "react";

import { useDesktopHost } from "../desktop-host/use-desktop-host.ts";

export interface BrowserPaletteController {
  open(this: void, initialScope?: Scope): void;
  /** Opens it on everything, with `query` already typed. */
  search(this: void, query: string): void;
}

export const BrowserPaletteContext = createContext<BrowserPaletteController | null>(null);

/**
 * Opens the Command palette on everything with words already typed: that of the window on the Desktop, that of the page
 * in a browser. Absent where there is none.
 */
export function useSearchEverywhere(): ((query: string) => void) | undefined {
  const desktopHost = useDesktopHost();
  const browserPalette = use(BrowserPaletteContext);
  return desktopHost ? (query) => desktopHost.searchEverywhere(query) : browserPalette?.search;
}
