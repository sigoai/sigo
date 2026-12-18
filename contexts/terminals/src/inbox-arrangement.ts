import { compareInboxEntries, INBOX_GROUPS, type InboxEntry, type InboxGroup } from "./inbox.ts";
import { sameTerminalReference, type TerminalReference } from "./reference.ts";

export interface InboxHelper extends InboxEntry {
  depth: number;
}

/** One Inbox row: an Agent with a Pane, followed by its helper sub-agents in tree order. */
export interface InboxRow {
  entry: InboxEntry;
  helpers: InboxHelper[];
}

export interface InboxSection {
  group: InboxGroup;
  rows: InboxRow[];
}

function key({ environmentId, coreId, terminalId }: TerminalReference): string {
  return JSON.stringify([environmentId, coreId, terminalId]);
}

function urgency({ entry, helpers }: InboxRow): InboxGroup {
  if (helpers.some((child) => child.group === "attention")) return "attention";
  if (entry.group === "idle" && helpers.some((child) => child.group === "active")) return "active";
  return entry.group;
}

/** Agents with a Pane serve as tree roots; sub-agents can escalate urgency while keeping their own Done message on the child entry. */
export function arrangeInbox(entries: readonly InboxEntry[]): InboxSection[] {
  const sorted = [...entries].sort(compareInboxEntries);
  const byAddress = new Map(sorted.map((entry) => [key(entry.reference), entry]));
  const children = new Map<InboxEntry, InboxEntry[]>();
  const roots = [];
  for (const entry of sorted) {
    const parent = entry.parent && byAddress.get(key(entry.parent));
    if (parent) {
      const siblings = children.get(parent);
      if (siblings) siblings.push(entry);
      else children.set(parent, [entry]);
    } else if (!entry.detached) roots.push(entry);
  }

  const shown = new Set<InboxEntry>();
  function descend(entry: InboxEntry, helpers: InboxHelper[], depth: number): void {
    for (const child of children.get(entry) ?? []) {
      if (shown.has(child)) continue;
      shown.add(child);
      const group = child.detached && child.group === "done" ? "idle" : child.group;
      helpers.push({ ...child, group, depth });
      descend(child, helpers, depth + 1);
    }
  }

  const sections = new Map<InboxGroup, InboxRow[]>(INBOX_GROUPS.map((group) => [group, []]));
  function add(entry: InboxEntry) {
    shown.add(entry);
    const row: InboxRow = { entry, helpers: [] };
    descend(entry, row.helpers, 1);
    sections.get(urgency(row))?.push(row);
  }
  for (const entry of roots) add(entry);
  // If no ancestor in the parent chain has a visible root (e.g., parent terminal was parked), still show sub-agents that own a Pane.
  for (const entry of sorted) if (!entry.detached && !shown.has(entry)) add(entry);

  return [...sections].map(([group, rows]) => ({
    group,
    rows: [...rows].sort((a, b) =>
      compareInboxEntries({ ...a.entry, group }, { ...b.entry, group }),
    ),
  }));
}

/** Entries needing attention in display order, stepped through via Cmd+J. */
export function attentionOrder(sections: readonly InboxSection[]): InboxEntry[] {
  return sections.flatMap(({ rows }) =>
    rows.flatMap(({ entry, helpers }) =>
      [entry, ...helpers].filter((item) => item.group === "attention"),
    ),
  );
}

/** Next Needs you entry after the current terminal; starts from the first if current is not in the list, and wraps back to the start after the end. */
export function nextAttention(
  sections: readonly InboxSection[],
  current: TerminalReference | undefined,
): InboxEntry | undefined {
  const order = attentionOrder(sections);
  const index = current
    ? order.findIndex((entry) => sameTerminalReference(entry.reference, current))
    : -1;
  const next = order[(index + 1) % order.length];
  return next && current && sameTerminalReference(next.reference, current) ? undefined : next;
}
