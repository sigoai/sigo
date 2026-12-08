import type { TerminalReference } from "@sigo/terminals/contract";
import { createContext, use } from "react";

export interface TerminalPeekNavigation {
  readonly active: TerminalReference | null;
  /** Open a confirmed layout miss in the currently displayed Computer's workbench. */
  open(reference: TerminalReference): boolean;
  close(): void;
}

export const TerminalPeekContext = createContext<TerminalPeekNavigation | undefined>(undefined);

export function useTerminalPeek(): TerminalPeekNavigation | undefined {
  return use(TerminalPeekContext);
}
