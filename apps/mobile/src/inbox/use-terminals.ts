// What Terminals shows: rows, Spaces, reach, and what it says when there are no rows.
import { useStore } from "@sigo/state/react";
import type { AccountNotification, WorkspaceInboxItem } from "@sigo/workspaces/contract";

import { outsideRows, spaceRows, type SpaceRow } from "../account/space-rows.ts";
import { OUTSIDE_NAME } from "../account/space-target.ts";
import type { Computer } from "../account/use-computers.ts";
import type { ComputerInbox } from "./account-inbox-feed.ts";
import { computerSpacesStore } from "./computer-spaces-store.ts";
import { accountInboxView } from "./inbox-view.ts";
import type { InboxComputersState } from "./inbox-visibility.ts";
import { accessNote, accountSpaces, spaceList, type AccountSpace } from "./space-list.ts";
import type { ShellItem } from "./terminal-row.tsx";
import { terminalsSpaceStore } from "./terminals-space-store.ts";
import {
  noConnectionNote,
  outsideKey,
  reachOf,
  terminalsView,
  type Reach,
} from "./terminals-view.ts";

export interface ChosenPlace {
  readonly key: string;
  readonly name: string;
  readonly environmentId: string;
  /** Undefined for what no Space shows. */
  readonly space: AccountSpace | undefined;
}

/** Agents have their own rows: what is left are plain shells that still run. */
function shellItems(rows: readonly SpaceRow[]): ShellItem[] {
  return rows.flatMap(({ name, agent, line = "", target }) =>
    target && !agent ? [{ reference: target.reference, name, line, place: target.place }] : [],
  );
}

export type Terminals = ReturnType<typeof useTerminals>;

export function useTerminals({
  inboxes,
  computers,
  computersState,
  people,
  waitingCount,
  notifications,
  readAt,
  followed,
  now,
}: {
  readonly inboxes: readonly ComputerInbox[];
  readonly computers: readonly Computer[];
  readonly computersState: InboxComputersState;
  readonly people: readonly WorkspaceInboxItem[];
  readonly waitingCount: number;
  readonly notifications: readonly AccountNotification[];
  /** When the list of computers was last read; 0 when it never was. */
  readonly readAt: number;
  /** The computers that the phone connects to by itself. The others keep what they showed last. */
  readonly followed: ReadonlySet<string>;
  readonly now: number;
}) {
  const { chosen: wanted, front } = useStore(terminalsSpaceStore, (state) => state);
  const reads = useStore(computerSpacesStore, (state) => state);
  const { spaces, spaceOf } = accountSpaces(
    computers.map(({ id }) => id),
    reads,
  );
  const entriesOf = (id: string) =>
    inboxes.find(({ computer }) => computer.id === id)?.inbox?.entries ?? [];
  const groups = spaceList({ computers, reads, entriesOf, now });

  // A Space that was closed elsewhere, or that a restart has not found yet, is not a page of its own.
  const space = spaces.find(({ key }) => key === wanted);
  const outside = computers.find(({ id }) => outsideKey(id) === wanted);
  const chosen: ChosenPlace | undefined = space
    ? { key: space.key, name: space.name, environmentId: space.environmentId, space }
    : outside && wanted
      ? { key: wanted, name: OUTSIDE_NAME, environmentId: outside.id, space: undefined }
      : undefined;

  const all = terminalsView(inboxes, spaceOf, undefined);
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

  function shellsOf(place: ChosenPlace): ShellItem[] {
    const read = reads[place.environmentId];
    if (!read?.directory) return [];
    const source = {
      directory: read.directory,
      entries: entriesOf(place.environmentId),
      off: reachable(place.environmentId) === "away",
      now,
    };
    if (!place.space)
      return shellItems(
        outsideRows({ ...source, layouts: read.layouts, failedCoreIds: read.failedCoreIds }),
      );
    const { coreId, spaceId } = place.space.space;
    const at = read.directory.cores.findIndex((core) => core.coreId === coreId);
    return shellItems(spaceRows({ ...source, layout: read.layouts[at], coreId, spaceId }));
  }
  const shells: ShellItem[] = chosen
    ? shellsOf(chosen)
    : account.degraded.flatMap(({ computer, terminals }) =>
        terminals.map(({ reference, title }) => ({ reference, name: title, line: computer.name })),
      );

  // A row of a computer that is out of reach has no red dot, so it does not ask from another Space either.
  const waiting = ({ sections }: typeof all) =>
    sections
      .find(({ group }) => group === "attention")
      ?.rows.filter(({ entry }) => reachable(entry.reference.environmentId) !== "away").length ?? 0;
  const others = people.length + pending + waitingCount;
  const rows = view.sections.length + view.later.length + shells.length;
  const hasRows = rows + (chosen ? 0 : others + notifications.length + approvals.length) > 0;
  const asking = inboxes.some(
    (inbox) => !inbox.inbox && !inbox.refused && reachOf(inbox) === "connecting",
  );
  /** The computer whose way in takes the place of an empty list. */
  const closed = groups.filter(({ access, machine }) => access !== undefined && !machine);
  const locked = closed.find(({ computer }) => computer.id === front) ?? closed[0];
  /** No computer has answered yet. */
  const loading =
    !hasRows &&
    !chosen &&
    !still &&
    !locked &&
    ((!computersState.loaded && !computersState.failed && inboxes.length === 0) || asking);
  /** What is shown is from the last time until these have answered. */
  const updating =
    hasRows && !still
      ? inboxes
          .filter(
            (inbox) =>
              reachOf(inbox) === "connecting" &&
              !inbox.refused &&
              followed.has(inbox.computer.id) &&
              !accessNote(reads[inbox.computer.id]?.kind) &&
              (!chosen || chosen.environmentId === inbox.computer.id),
          )
          .map(({ computer }) => computer.name)
      : [];
  return {
    view,
    groups,
    spaces,
    spaceOf,
    chosen,
    approvals,
    shells,
    refused: account.refused.filter(({ computer }) => !accessNote(reads[computer.id]?.kind)),
    /** With nothing else to show, what this computer needs is the page itself. */
    inPage: !hasRows && !loading && !still && !chosen ? locked?.computer : undefined,
    computers: account.computers,
    reachOf: reachable,
    still,
    /** How old the page is while the phone has no connection. */
    oldNote: still ? noConnectionNote(readAt || null, now) : undefined,
    /** Something that the chosen Space leaves out needs the person. */
    waitsElsewhere: chosen !== undefined && (waiting(all) > waiting(view) || others > 0),
    hasRows,
    loading,
    updating,
    /** Every computer that has not answered is out of reach. */
    unreachable: inboxes.some((inbox) => !inbox.refused && reachOf(inbox) === "away"),
  };
}
