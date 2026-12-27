import { loanOffer } from "@sigo/commands/lending";
import type { InboxEntry, TerminalReference } from "@sigo/terminals/contract";
import { createContext, use } from "react";

/** A terminal that a person wants to lend. */
export interface TerminalToLend {
  readonly reference: TerminalReference;
  readonly title: string;
}

export interface Lending {
  /** Opens the dialog. Nothing is lent before its button. */
  readonly lend: (terminal: TerminalToLend) => void;
  readonly takeBack: (terminal: TerminalToLend, botName: string) => void;
}

/** Missing in a page of the Desktop app, whose own menus lend. */
export const LendingContext = createContext<Lending | undefined>(undefined);

/** What the menu of an agent offers about lending. A terminal without an agent has nothing. */
export function useLoanAction(
  entry: InboxEntry | undefined,
): { readonly label: string; readonly run: () => void } | undefined {
  const lending = use(LendingContext);
  const offer = entry && loanOffer(entry);
  if (!lending || !offer) return undefined;
  const { label, takeBackFrom } = offer;
  const terminal = { reference: entry.reference, title: entry.title };
  return {
    label,
    run: () =>
      takeBackFrom === undefined
        ? lending.lend(terminal)
        : lending.takeBack(terminal, takeBackFrom),
  };
}
