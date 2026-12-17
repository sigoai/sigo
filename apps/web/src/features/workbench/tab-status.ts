import type { LayoutNode } from "@sigo/layout/contract";
import { INBOX_GROUPS, type InboxEntry, type InboxGroup } from "@sigo/terminals/contract";

import { agentLabel } from "./pane-status.ts";

// Tab status dot: takes the highest-priority Inbox group across all Pane terminals in the Tab (Needs you > Done > In progress > Idle).
// Grouping comes from the Inbox projection (inboxGroupOf); this only compares ranks rather than remapping agent states.

/** Terminal addresses shown by Panes in the layout tree (depth-first, duplicates possible). */
export function paneTerminals(node: LayoutNode): string[] {
  if (node.type === "row" || node.type === "column")
    return (node.children ?? []).flatMap(paneTerminals);
  const terminal = node.type === "block" ? node.content?.terminal : undefined;
  return terminal ? [terminal] : [];
}

/** Defaults to Idle when no terminal in the Tab has reported status. */
export function tabStatus(
  root: LayoutNode,
  core: { environmentId: string; coreId: string },
  entries: readonly InboxEntry[],
): InboxGroup {
  const addresses = new Set(paneTerminals(root));
  let rank = INBOX_GROUPS.length - 1;
  for (const { reference, group } of entries) {
    if (
      reference.environmentId !== core.environmentId ||
      reference.coreId !== core.coreId ||
      !addresses.has(reference.terminalId)
    )
      continue;
    rank = Math.min(rank, INBOX_GROUPS.indexOf(group));
  }
  return INBOX_GROUPS[rank] ?? "idle";
}

/**
 * Agent shown on the Tab's leading mark: the first Pane terminal (layout order) that reported an agent, matching the lead Pane `tabLabel` follows.
 * Null when no terminal in the Tab reported one, so the Tab shows the shell mark.
 */
export function tabAgent(
  root: LayoutNode,
  core: { environmentId: string; coreId: string },
  entries: readonly InboxEntry[],
): string | null {
  for (const address of paneTerminals(root)) {
    const entry = entries.find(
      ({ reference }) =>
        reference.environmentId === core.environmentId &&
        reference.coreId === core.coreId &&
        reference.terminalId === address,
    );
    const agent = agentLabel(entry?.agent ?? null);
    if (agent) return agent;
  }
  return null;
}
