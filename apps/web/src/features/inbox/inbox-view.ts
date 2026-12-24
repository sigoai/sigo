import type { ComputerInbox } from "@sigo/environment/client";
import {
  arrangeInbox,
  attentionOrder,
  partitionSnoozed,
  sameTerminalReference,
  type InboxEntry,
  type InboxGroup,
  type InboxRow,
  type OperationApproval,
  type TerminalInbox,
  type TerminalReference,
} from "@sigo/terminals/contract";

import { offlineFor } from "../computers/offline-for.ts";

// What the account's Inbox shows, from one Inbox per computer. The computers own every state in it.

export type AccountComputerInbox = ComputerInbox<TerminalInbox>;

/** Why a computer refused its Inbox. It is asked again now and then, never for approval. */
export type InboxRefusal = "approval" | "revoked" | "update";

export type InboxListGroup = InboxGroup | "pinned" | "snoozed";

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
  /** What needs an answer, first one first. */
  readonly waiting: readonly InboxEntry[];
  readonly approvals: readonly OperationApproval[];
  /** How many agents and operations need you; muted agents do not count. */
  readonly needsYou: number;
  readonly computerNames: ReadonlyMap<string, string>;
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

export function accountInboxView(
  inboxes: readonly AccountComputerInbox[],
  followed: ReadonlySet<string>,
  now: number,
): AccountInboxView {
  const live = inboxes.filter(({ computer, connected }) => computer.online && connected);
  const { entries, snoozed } = partitionSnoozed(live.flatMap(({ inbox }) => inbox?.entries ?? []));
  const sections = arrangeInbox(entries);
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
  const waiting = attentionOrder(sections);
  const approvals = live.flatMap(({ inbox }) => inbox?.approvals ?? []);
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
    waiting,
    approvals,
    needsYou:
      waiting.filter(({ mark }) => !mark.muted).length +
      approvals.filter(({ state }) => state === "pending").length,
    computerNames: new Map(inboxes.map(({ computer }) => [computer.id, computer.name])),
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

/** What the Inbox holds about one terminal; undefined when its computer reported nothing about it. */
export function inboxEntryOf(
  inboxes: readonly AccountComputerInbox[],
  reference: TerminalReference,
): InboxEntry | undefined {
  return inboxes
    .find(({ computer }) => computer.id === reference.environmentId)
    ?.inbox?.entries.find((entry) => sameTerminalReference(entry.reference, reference));
}

/** Where an agent works: the folder it runs in. */
export function entryFolder({ cwd }: Pick<InboxEntry, "cwd">): string {
  return cwd?.split("/").findLast(Boolean) ?? "";
}
