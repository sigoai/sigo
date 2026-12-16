import {
  AGENT_STATES,
  arrangeInbox,
  compareInboxEntries,
  inboxGroupOf,
  type InboxEntry,
  type InboxSection,
  nextAttention,
  NO_INBOX_MARK,
  partitionSnoozed,
  type AgentState,
  type TerminalReference,
} from "../../src/contract.ts";

// Generator for `inbox/inbox.json`: state-to-group mapping, entry ordering, the grouped Inbox
// arrangement with helper sub-agents, Needs you stepping, and snoozed partitioning.

export const INBOX_VECTORS = "inbox/inbox.json";

const ENVIRONMENT = "env-1";

interface EntrySpec {
  core?: string;
  address: string;
  state: AgentState | null;
  turn?: number;
  seen?: number | null;
  since?: number | null;
  createdAt?: number | null;
  parent?: string;
  detached?: true;
  snoozedUntil?: number;
}

function reference(core: string, address: string): TerminalReference {
  return { environmentId: ENVIRONMENT, coreId: core, address };
}

/** Build a complete entry; `parent` is `core:address` or a bare address on the same core. */
export function entry(spec: EntrySpec): InboxEntry {
  const core = spec.core ?? "core-a";
  const turn = spec.turn ?? 1;
  const [parentCore, parentAddress] = spec.parent?.includes(":")
    ? spec.parent.split(":")
    : [core, spec.parent];
  return {
    reference: reference(core, spec.address),
    createdAt: spec.createdAt === undefined ? 1_000 : spec.createdAt,
    group: inboxGroupOf(spec.state, turn, spec.seen ?? null),
    state: spec.state,
    title: `Agent ${spec.address}`,
    agent: "claude",
    kind: spec.state === "blocked" ? "permission" : null,
    message: null,
    progress: null,
    since: spec.since === undefined ? 10_000 : spec.since,
    turn,
    parent: parentAddress ? reference(parentCore ?? core, parentAddress) : null,
    ...(spec.detached && { detached: true }),
    cwd: null,
    request: null,
    mark: { ...NO_INBOX_MARK, snoozedUntil: spec.snoozedUntil ?? null },
  };
}

export const label = ({ reference: { coreId, address } }: Pick<InboxEntry, "reference">): string =>
  `${coreId}:${address}`;

export function compactSections(sections: readonly InboxSection[]) {
  return sections.map(({ group, rows }) => ({
    group,
    rows: rows.map(({ entry: root, helpers }) => ({
      entry: label(root),
      helpers: helpers.map((helper) => ({
        entry: label(helper),
        group: helper.group,
        depth: helper.depth,
      })),
    })),
  }));
}

const GROUP_INPUTS: [AgentState | null, number, number | null][] = [
  ...AGENT_STATES.map((state): [AgentState, number, null] => [state, 3, null]),
  [null, 3, null],
  ["idle", 3, 2],
  ["idle", 3, 3],
  ["done", 3, 2],
  ["done", 3, 3],
  ["done", 3, 4],
  ["blocked", 3, 3],
  ["working", 3, 3],
];

export const SORT_INPUT: EntrySpec[] = [
  { address: "t-idle", state: "idle", seen: 1 },
  { address: "t-working-old", state: "working", since: 5_000 },
  { address: "t-working-new", state: "working", since: 9_000 },
  { address: "t-blocked", state: "blocked", since: 1_000 },
  { address: "t-error", state: "error", since: 2_000 },
  { address: "t-done", state: "done", since: 3_000 },
  { address: "t-null-since", state: "working", since: null },
  { address: "t-created-late", state: "working", since: 9_000, createdAt: 2_000 },
  { address: "t-created-null", state: "working", since: 9_000, createdAt: null },
  { core: "core-b", address: "t-working-new", state: "working", since: 9_000 },
];

/** Ties on group, `since`, and `createdAt` fall back to `localeCompare` over the JSON reference key. */
export const LOCALE_TIE_INPUT: EntrySpec[] = [
  "t10",
  "t9",
  "T2",
  "t1",
  "_a",
  "a",
  "B",
  "b-1",
  "b_1",
  "é",
].map((address) => ({ address, state: "idle", seen: 1 }));

export const ARRANGEMENTS: { name: string; description: string; entries: EntrySpec[] }[] = [
  {
    name: "groups-in-order",
    description: "One root per group; sections always list all four groups in order.",
    entries: [
      { address: "t1", state: "idle", seen: 1 },
      { address: "t2", state: "working" },
      { address: "t3", state: "done" },
      { address: "t4", state: "blocked" },
    ],
  },
  {
    name: "helpers-escalate",
    description:
      "An Idle root with an In progress helper moves to In progress; a helper that needs you moves its root to Needs you; a detached Done helper shows as Idle.",
    entries: [
      { address: "root-a", state: "idle", seen: 1, since: 5_000 },
      { address: "help-a1", state: "working", parent: "root-a", detached: true, since: 6_000 },
      { address: "help-a2", state: "done", parent: "root-a", detached: true, since: 7_000 },
      { address: "root-b", state: "done", since: 4_000 },
      { address: "help-b1", state: "working", parent: "root-b", since: 3_000 },
      { address: "help-b2", state: "blocked", parent: "help-b1", detached: true, since: 2_000 },
      { address: "root-c", state: "error", since: 1_000 },
    ],
  },
  {
    name: "orphans-and-cores",
    description:
      "A helper whose parent is absent shows as a root only when it owns a Pane; parents match on the full reference, so a same address on another core is not a parent.",
    entries: [
      { address: "orphan-pane", state: "working", parent: "gone", since: 8_000 },
      {
        address: "orphan-detached",
        state: "blocked",
        parent: "gone",
        detached: true,
        since: 7_000,
      },
      { core: "core-a", address: "root", state: "idle", seen: 1, since: 6_000 },
      { core: "core-b", address: "child", state: "working", parent: "core-b:root", since: 5_000 },
      { core: "core-b", address: "root", state: "done", since: 4_000 },
      { core: "core-a", address: "child", state: "blocked", parent: "core-a:root", since: 3_000 },
    ],
  },
];

export function inboxVectors() {
  const sortEntries = SORT_INPUT.map(entry);
  const localeEntries = LOCALE_TIE_INPUT.map(entry);
  const stepping = arrangeInbox(ARRANGEMENTS[1]?.entries.map(entry) ?? []);
  const attention = [undefined, "core-a:root-c", "core-a:help-b2", "core-a:root-a"];
  const snoozed = [
    { address: "s1", state: "blocked", since: 1_000, snoozedUntil: 50_000 },
    { address: "s2", state: "working", since: 2_000 },
    { address: "s3", state: "error", since: 3_000, snoozedUntil: 40_000 },
  ] satisfies EntrySpec[];
  const partition = partitionSnoozed(snoozed.map(entry));
  return {
    description:
      "Inbox ordering and grouping (contexts/terminals/src/inbox.ts, inbox-arrangement.ts). Entries are full InboxEntry values; outputs name entries as `coreId:address`. Ties sort by String.prototype.localeCompare (ICU root collation) of the JSON array [environmentId, coreId, address], not by code points.",
    groups: GROUP_INPUTS.map(([state, turn, seen]) => ({
      state,
      turn,
      seen,
      group: inboxGroupOf(state, turn, seen),
    })),
    sort: { entries: sortEntries, order: [...sortEntries].sort(compareInboxEntries).map(label) },
    localeTieBreak: {
      entries: localeEntries,
      order: [...localeEntries].sort(compareInboxEntries).map(label),
    },
    arrangements: ARRANGEMENTS.map(({ name, description, entries }) => {
      const input = entries.map(entry);
      return { name, description, entries: input, sections: compactSections(arrangeInbox(input)) };
    }),
    nextAttention: {
      arrangement: ARRANGEMENTS[1]?.name,
      steps: attention.map((current) => {
        const [core = "", address = ""] = current?.split(":") ?? [];
        const next = nextAttention(stepping, current ? reference(core, address) : undefined);
        return { current: current ?? null, next: next ? label(next) : null };
      }),
    },
    snoozed: {
      entries: snoozed.map(entry),
      remaining: partition.entries.map(label),
      snoozed: partition.snoozed.map(label),
    },
  };
}
