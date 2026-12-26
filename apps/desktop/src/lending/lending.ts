import { lentNotice, takenBackNotice } from "@sigo/commands/lending";
import { type Accessor, computed, signal } from "nsh";
import {
  type InboxEntrySliceVm,
  type SidebarInboxSliceVm,
  SigoInbox,
  SigoWebSurface,
  type TerminalTargetVm,
} from "sigo-native";

import { sameTerminal, terminalKey } from "../shell/terminal-ref.ts";
import { type DesktopMenuEntry, menuLabel, toast, toastFailure } from "../ui/index.ts";

/** What lending needs to know about the agent of a terminal. */
export type LendEntry = Pick<
  InboxEntrySliceVm,
  "target" | "title" | "agent" | "computerName" | "computerOffline" | "loan"
>;

export interface LendActions {
  /** Opens the dialog. Nothing is lent before its button (decision 0209). */
  readonly lend: (entry: LendEntry) => void;
  /** Ends the loan at once: the agent goes on as it was, so there is nothing to ask. */
  readonly takeBack: (entry: LendEntry) => void;
}

/** The terminal that the dialog is about. */
export const lendAsked = signal<LendEntry | null>(null);

/** The pages of Bots live in the Web surface; its routes are the same for each computer. */
export function botRoute(botId: string, environmentId: string): string {
  return `/?bot=${encodeURIComponent(botId)}&env=${encodeURIComponent(environmentId)}`;
}

export function openBotPage(botId: string, environmentId: string, title: string): void {
  void SigoWebSurface.openTab(`bot:${botId}`, botRoute(botId, environmentId), title).catch(
    toastFailure(`Could not open ${title}. Try again.`),
  );
}

export function sayLent(title: string, bot: { botId: string; name: string }, env: string): void {
  toast({
    title: lentNotice(title, bot.name),
    action: { label: "Open conversation", onPress: () => openBotPage(bot.botId, env, bot.name) },
  });
}

/** A click that nobody confirmed keeps its ID, so pressing again counts once. */
const unconfirmed = new Map<string, string>();

async function takeBack({ target, title, loan }: LendEntry): Promise<void> {
  if (target.kind !== "terminal" || !loan) return;
  const key = terminalKey(target);
  const operationId = unconfirmed.get(key) ?? crypto.randomUUID();
  unconfirmed.set(key, operationId);
  try {
    await SigoInbox.takeBackTerminal(target, operationId);
    unconfirmed.delete(key);
    toast({ title: takenBackNotice(title, loan.botName) });
  } catch (error) {
    toast({
      tone: "danger",
      title: `Could not take back ${title}`,
      description: error instanceof Error ? error.message : "Check its computer and try again.",
    });
  }
}

export const nativeLendActions: LendActions = {
  lend: (entry) => lendAsked.set(entry),
  takeBack: (entry) => void takeBack(entry),
};

/** The last row about an agent. A terminal without an agent, and the task of a Bot, have none. */
export function loanRow(entry: LendEntry, actions: LendActions): DesktopMenuEntry {
  if (entry.target.kind !== "terminal" || (!entry.loan && !entry.agent)) return null;
  const offline = entry.computerOffline;
  const [label, run] = entry.loan
    ? ["Take back", actions.takeBack]
    : [offline ? "Lend to a Bot" : "Lend to a Bot…", actions.lend];
  return {
    id: entry.loan ? "agent-take-back" : "agent-lend",
    label: menuLabel(label, offline ? "Offline" : null),
    icon: "arrow-right-to-line",
    ...(offline ? { disabled: true } : { onSelect: () => run(entry) }),
  };
}

/** What the account knows about the agent of a terminal. */
export function entryOf(
  inbox: Accessor<SidebarInboxSliceVm | undefined>,
  terminal: Accessor<TerminalTargetVm>,
): Accessor<InboxEntrySliceVm | null> {
  return computed(
    () =>
      inbox()?.entries.find(
        ({ target }) => target.kind === "terminal" && sameTerminal(target, terminal()),
      ) ?? null,
  );
}
