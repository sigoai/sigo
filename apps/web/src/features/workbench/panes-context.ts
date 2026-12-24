import type { TerminalDirectory } from "@sigo/terminals/contract";
import { createContext, use } from "react";

/** The panes under a sheet, for a terminal in it that can become one of them. */
export interface PanesInFront {
  readonly core: TerminalDirectory["cores"][number];
  /** Opens a terminal beside the focused pane. False when that did not work; the page says why. */
  readonly openAsPane: (terminalId: string) => Promise<boolean>;
}

export const PanesContext = createContext<PanesInFront | undefined>(undefined);

export function usePanesInFront(): PanesInFront {
  const panes = use(PanesContext);
  if (!panes) throw new Error("A terminal over the panes needs the page of a Space.");
  return panes;
}
