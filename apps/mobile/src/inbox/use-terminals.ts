// What the first page of the iPhone shows: rows, Spaces, reach, and what it says when there are no rows.
import { useStore } from "@sigo/state/react";
import type { AccountNotification, WorkspaceInboxItem } from "@sigo/workspaces/contract";

import type { WaitingLocalTask } from "../bots/use-account-bots.ts";
import type { ComputerInbox } from "./account-inbox-feed.ts";
import { accountInboxView } from "./inbox-view.ts";
import type { InboxComputersState } from "./inbox-visibility.ts";
import { terminalsSpaceStore } from "./terminals-space-store.ts";
import { reachOf, shownSpaces, terminalsView, type Reach } from "./terminals-view.ts";
import { useTerminalSpaces } from "./use-terminal-spaces.tsx";

export function useTerminals({
  service,
  inboxes,
  computersState,
  localTasks,
  people,
  notifications,
}: {
  readonly service: URL;
  readonly inboxes: readonly ComputerInbox[];
  readonly computersState: InboxComputersState;
  readonly localTasks: readonly WaitingLocalTask[];
  readonly people: readonly WorkspaceInboxItem[];
  readonly notifications: readonly AccountNotification[];
}) {
  const wanted = useStore(terminalsSpaceStore, ({ chosen }) => chosen);
  const spaceOf = useTerminalSpaces(service, inboxes);
  const all = terminalsView(inboxes, spaceOf, undefined);
  const spaces = shownSpaces(inboxes, all, spaceOf);
  // A Space whose last agent is gone, or that a restart has not found yet, is not a page of its own.
  const chosen = spaces.find(({ key }) => key === wanted);
  const view = chosen ? terminalsView(inboxes, spaceOf, chosen.key) : all;
  const account = accountInboxView(inboxes, { kind: "all" });
  const approvals = inboxes.flatMap(({ inbox, connected }) =>
    connected ? (inbox?.approvals ?? []) : [],
  );
  const pending = approvals.filter(({ state }) => state === "pending").length;
  /** The phone itself has no connection, so nothing on the page is known to be true now. */
  const still = computersState.failed && !inboxes.some(({ connected }) => connected);
  const reach = new Map(inboxes.map((inbox) => [inbox.computer.id, reachOf(inbox)]));
  const reachable = (environmentId: string): Reach =>
    still ? "connecting" : (reach.get(environmentId) ?? "away");
  // A row of a computer that is out of reach has no red dot, so it does not ask from another Space either.
  const waiting = ({ sections }: typeof all) =>
    sections
      .find(({ group }) => group === "attention")
      ?.rows.filter(({ entry }) => reachable(entry.reference.environmentId) !== "away").length ?? 0;
  const others = localTasks.length + people.length + pending;
  const hasRows =
    all.sections.length +
      all.later.length +
      account.degraded.length +
      others +
      notifications.length +
      approvals.length >
    0;
  const asking = inboxes.some(
    (inbox) => !inbox.inbox && !inbox.refused && reachOf(inbox) === "connecting",
  );
  return {
    view,
    spaces,
    spaceOf,
    chosen,
    approvals,
    shells: account.degraded,
    refused: account.refused,
    computers: account.computers,
    reachOf: reachable,
    still,
    /** Something that the chosen Space leaves out needs the person. */
    waitsElsewhere: chosen !== undefined && (waiting(all) > waiting(view) || others > 0),
    hasRows,
    /** No computer has answered yet. */
    loading:
      !hasRows &&
      !still &&
      ((!computersState.loaded && !computersState.failed && inboxes.length === 0) || asking),
    /** Every computer that has not answered is out of reach. */
    unreachable: inboxes.some((inbox) => !inbox.refused && reachOf(inbox) === "away"),
  };
}
