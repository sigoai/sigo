// Who else waits for the person, for the row after an answer (rule A11): in the order of the first page, which leaves
// out a computer that cannot be reached and an agent that is muted.
import { useStore } from "@sigo/state/react";
import {
  sameTerminalReference,
  type InboxEntry,
  type TerminalReference,
} from "@sigo/terminals/contract";

import type { ComputerInbox } from "./inbox/account-inbox-feed.ts";
import { accountInboxesStore } from "./inbox/account-inboxes-store.ts";
import { askSummary } from "./inbox/inbox-view.ts";
import { reachOf, rowSpeaker, terminalsView } from "./inbox/terminals-view.ts";
import { AgentMark, type ChatNext } from "./ui/index.ts";

/**
 * Everyone that waits, except the one that was just answered. A Bot is answered on its own page, without a terminal.
 * shortcut: the questions of Bots are not in it, because their page is not a terminal; add them once a Bot chat can be
 * opened from here.
 */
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

export function useNextWaiting(
  current: TerminalReference | undefined,
  onNext: (entry: InboxEntry) => void,
): ChatNext | undefined {
  const waiting = useStore(accountInboxesStore, (inboxes) => inboxes);
  const entries = waitingBesides(waiting, current);
  const [next] = entries;
  return (
    next && {
      name: next.title,
      question: askSummary(next) ?? "",
      left: entries.length,
      mark: <AgentMark agent={next.agent} size={30} />,
      onOpen: () => onNext(next),
    }
  );
}
