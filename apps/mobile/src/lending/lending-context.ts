import { useStore } from "@sigo/state/react";
import {
  sameTerminalReference,
  type InboxEntry,
  type TerminalReference,
} from "@sigo/terminals/contract";
import { createContext, use } from "react";

import { accountInboxesStore } from "../inbox/account-inboxes-store.ts";

/** A terminal that a person wants to lend. */
export interface TerminalToLend {
  readonly reference: TerminalReference;
  readonly title: string;
}

export interface Lending {
  /** Opens the sheet. Nothing is lent before its button. */
  readonly lend: (terminal: TerminalToLend) => void;
  readonly takeBack: (terminal: TerminalToLend, botName: string) => void;
  /** Where a new agent can be started. */
  readonly newTerminal: () => void;
}

export const LendingContext = createContext<Lending | undefined>(undefined);

export interface LoanAction {
  readonly label: string;
  readonly run: () => void;
}

/** What the menu of an agent offers about lending. A terminal without an agent has nothing. */
export function useLoanAction(entry: InboxEntry | undefined): LoanAction | undefined {
  const lending = use(LendingContext);
  if (!lending || !entry) return undefined;
  const { agent, loan, reference, title } = entry;
  const terminal = { reference, title };
  if (loan) return { label: "Take back", run: () => lending.takeBack(terminal, loan.botName) };
  return agent ? { label: "Lend to a Bot…", run: () => lending.lend(terminal) } : undefined;
}

/** What the account knows about the agent of a terminal on the screen. */
export function useTerminalEntry(reference: TerminalReference): InboxEntry | undefined {
  return useStore(accountInboxesStore, (inboxes) =>
    inboxes
      .find(({ computer }) => computer.id === reference.environmentId)
      ?.inbox?.entries.find((entry) => sameTerminalReference(entry.reference, reference)),
  );
}
