import type { ComputerInbox } from "@sigo/environment/client";
import {
  arrangeInbox,
  attentionOrder,
  partitionSnoozed,
  type InboxEntry,
  type InboxGroup,
  type InboxRow,
  type OperationApproval,
  type TerminalInbox,
} from "@sigo/terminals/contract";

import { offlineFor } from "../computers/offline-for.ts";

// What the account's Inbox shows, from one Inbox per computer. The computers own every state in it.

export type AccountComputerInbox = ComputerInbox<TerminalInbox>;

/** Why a computer refused its Inbox. It is asked again now and then, never for approval. */
export type InboxRefusal = "approval" | "revoked" | "update";

export type InboxListGroup = InboxGroup | "pinned" | "snoozed";

/** What waits for a person comes first (decision 0231). */
const GROUP_ORDER = ["pinned", "attention", "done", "active", "snoozed", "idle"] as const;

/** A computer whose agents cannot be opened or answered now, with what it last reported. */
interface AwayComputer {
  readonly id: string;
  readonly name: string;
  readonly note: string;
  /** Why nothing can be done here, and what changes that. */
  readonly reason: string;
  readonly rows: readonly InboxRow[];
}

export interface AccountInboxView {
  readonly groups: readonly {
    readonly group: InboxListGroup;
    readonly rows: readonly InboxRow[];
  }[];
  readonly away: readonly AwayComputer[];
  /** Agents that need an answer, in the order of the groups. Mute is about pushes only, so muted ones are here. */
  readonly waiting: readonly InboxEntry[];
  readonly approvals: readonly OperationApproval[];
  readonly computerNames: ReadonlyMap<string, string>;
  /** Computers whose agents and operations are what they say now. */
  readonly connected: ReadonlySet<string>;
  /** Computers that are followed and have not answered yet. */
  readonly loading: boolean;
}

/**
 * Computers to follow: those that trust this browser, and the one in front once it has answered. A
 * cloud computer runs, and costs, while something is connected, so it is followed only in front; so
 * is every computer while nobody can say which ones are in the cloud.
 */
export function followedComputers(
  trusted: readonly string[],
  cloud: readonly string[] | undefined,
  answering: string | undefined,
): ReadonlySet<string> {
  const follow = cloud ? trusted.filter((id) => !cloud.includes(id)) : [];
  return new Set(answering ? [...follow, answering] : follow);
}

const REFUSAL_TEXT: Readonly<Record<string, readonly [note: string, reason: string]>> = {
  approval: ["Not approved", "It has not approved this browser. Open it to ask for approval."],
  revoked: ["No access", "It no longer trusts this browser. Open it to ask for approval."],
  update: ["Update needed", "Update Sigo on this computer to see its agents here."],
};

function awayState(
  { computer, refused }: AccountComputerInbox,
  followed: boolean,
  now: number,
): readonly [note: string, reason: string] {
  if (!computer.online)
    return [
      computer.lastSeenAt ? offlineFor(computer.lastSeenAt, now) : "Offline",
      "You can open and answer these when it is online again.",
    ];
  const refusal = refused === undefined ? undefined : REFUSAL_TEXT[refused];
  if (refusal) return refusal;
  if (!followed) return ["Not connected", "Open the computer to see its agents now."];
  return ["Connecting", "You can open and answer these when it is connected."];
}

/** An agent that needs the person has a row of its own, also when no tab shows it (decisions 0184 and 0227). */
function withRowWhileItAsks(entry: InboxEntry): InboxEntry {
  return entry.group === "attention" ? { ...entry, detached: undefined } : entry;
}

export function accountInboxView(
  inboxes: readonly AccountComputerInbox[],
  followed: ReadonlySet<string>,
  now: number,
): AccountInboxView {
  const live = inboxes.filter(({ computer, connected }) => computer.online && connected);
  const { entries, snoozed } = partitionSnoozed(live.flatMap(({ inbox }) => inbox?.entries ?? []));
  const sections = arrangeInbox(entries.map(withRowWhileItAsks));
  const rowsOf = new Map<InboxListGroup, InboxRow[]>([
    ["pinned", []],
    ["snoozed", snoozed.map((entry) => ({ entry, helpers: [] }))],
  ]);
  for (const { group, rows } of sections) {
    rowsOf.set(
      group,
      rows.filter(({ entry }) => !entry.mark.pinned),
    );
    rowsOf.get("pinned")?.push(...rows.filter(({ entry }) => entry.mark.pinned));
  }
  return {
    groups: GROUP_ORDER.map((group) => ({ group, rows: rowsOf.get(group) ?? [] })),
    away: inboxes.flatMap((item) => {
      const { computer, inbox, refused } = item;
      if (live.includes(item)) return [];
      const rows = arrangeInbox(inbox?.entries ?? []).flatMap((section) => section.rows);
      if (rows.length === 0 && (refused === undefined || !computer.online)) return [];
      const [note, reason] = awayState(item, followed.has(computer.id), now);
      return [{ id: computer.id, name: computer.name, note, reason, rows }];
    }),
    waiting: attentionOrder(sections),
    approvals: live.flatMap(({ inbox }) => inbox?.approvals ?? []),
    computerNames: new Map(inboxes.map(({ computer }) => [computer.id, computer.name])),
    connected: new Set(live.map(({ computer }) => computer.id)),
    loading: inboxes.some(
      ({ computer, connected, inbox, refused, failure }) =>
        computer.online &&
        followed.has(computer.id) &&
        !connected &&
        !inbox &&
        refused === undefined &&
        !failure,
    ),
  };
}

/** Where an agent works: the folder it runs in. */
export function entryFolder({ cwd }: Pick<InboxEntry, "cwd">): string {
  return cwd?.split("/").findLast(Boolean) ?? "";
}
