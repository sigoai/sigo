// Who else waits for the person, for the row after an answer (rule A11): in the order of the first page, which leaves
// out a computer that cannot be reached and an agent that is muted.
import { useStore } from "@sigo/state/react";
import {
  sameTerminalReference,
  type InboxEntry,
  type TerminalReference,
} from "@sigo/terminals/contract";

import { accountBotsStore } from "./bots/account-bots-store.ts";
import { botRows, type AccountBotEntry, type BotRow } from "./bots/bot-rows.ts";
import type { SelectedBotRef } from "./bots/bots-list-screen.tsx";
import type { ComputerInbox } from "./inbox/account-inbox-feed.ts";
import { accountInboxesStore } from "./inbox/account-inboxes-store.ts";
import { askSummary } from "./inbox/inbox-view.ts";
import { reachOf, rowSpeaker, terminalsView } from "./inbox/terminals-view.ts";
import { AgentMark, BotAvatar, type ChatNext } from "./ui/index.ts";

/** Every agent that waits, except the one that was just answered. */
export function waitingBesides(
  inboxes: readonly ComputerInbox[],
  current: TerminalReference | undefined,
): InboxEntry[] {
  const away = new Set(
    inboxes.filter((inbox) => reachOf(inbox) === "away").map(({ computer }) => computer.id),
  );
  const waiting = terminalsView(inboxes, () => undefined, undefined).sections.find(
    ({ group }) => group === "attention",
  );
  return (waiting?.rows ?? [])
    .map(rowSpeaker)
    .filter(
      ({ reference, mark }) =>
        !mark.muted &&
        !away.has(reference.environmentId) &&
        !(current && sameTerminalReference(reference, current)),
    );
}

/** Every Bot that waits, except the one that is open. It counts once, however much it asks. */
export function botsWaitingBesides(
  entries: readonly AccountBotEntry[],
  current: SelectedBotRef | undefined,
): BotRow[] {
  return botRows(entries, 0).filter(
    ({ needs, entry }) =>
      needs &&
      !(current && entry.environmentId === current.environmentId && entry.bot.id === current.botId),
  );
}

/** What opens next: an agent in its terminal, or a Bot in its conversation. */
export type NextUp = { readonly agent: InboxEntry } | { readonly bot: SelectedBotRef };

/** The agents come first, as Terminals does before Bots. */
export function useNextWaiting(
  current: { readonly agent: TerminalReference } | { readonly bot: SelectedBotRef },
  onNext: (next: NextUp) => void,
): ChatNext | undefined {
  const inboxes = useStore(accountInboxesStore, (stored) => stored);
  const accountBots = useStore(accountBotsStore, (stored) => stored);
  const agents = waitingBesides(inboxes, "agent" in current ? current.agent : undefined);
  const bots = botsWaitingBesides(accountBots, "bot" in current ? current.bot : undefined);
  const left = agents.length + bots.length;
  const [agent] = agents;
  if (agent)
    return {
      name: agent.title,
      question: askSummary(agent) ?? "",
      left,
      mark: <AgentMark agent={agent.agent} size={30} />,
      onOpen: () => onNext({ agent }),
    };
  const [row] = bots;
  if (!row) return undefined;
  const { environmentId, bot } = row.entry;
  return {
    name: bot.name,
    question: row.line,
    left,
    mark: <BotAvatar seed={bot.avatar.seed} tone={bot.avatar.tone} size="bar" />,
    onOpen: () => onNext({ bot: { environmentId, botId: bot.id } }),
  };
}
