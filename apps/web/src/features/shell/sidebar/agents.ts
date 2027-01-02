import {
  agentState,
  toUnixMs,
  type AgentMember,
  type AgentState,
} from "@sigo/commands/agent-groups";
import type { InboxEntry, InboxHelper, InboxRow } from "@sigo/terminals/contract";

import type { KnownPlaces } from "../../environment/known-places.ts";
import { rowKey } from "../../inbox/inbox-rows.tsx";
import { entryFolder, type AccountInboxView } from "../../inbox/inbox-view.ts";

export interface SidebarAgent extends AgentMember<SidebarAgent> {
  readonly entry: InboxEntry;
  readonly helper?: InboxHelper;
}

function stateOf(entry: InboxEntry): AgentState {
  if (entry.mark.snoozedUntil !== null) return "snoozed";
  if (entry.group === "attention") return "needs";
  if (entry.group === "active") return "working";
  return entry.group;
}

function agentOf(
  entry: InboxEntry,
  place: SidebarAgent["place"],
  withoutTab: boolean,
  helpers: readonly SidebarAgent[],
): SidebarAgent {
  return {
    key: rowKey(entry.reference),
    state: agentState({ state: stateOf(entry), helpers, waits: false, off: false }),
    place,
    since: toUnixMs(entry.since ?? 0),
    pinned: Boolean(entry.mark.pinned),
    withoutTab,
    helpers,
    entry,
  };
}

/** Places and tabs decide ties. Before layouts arrive, the folder is the only place known. */
export function sidebarAgents(view: AccountInboxView, places: readonly KnownPlaces[]) {
  const remaining = new Map<string, InboxRow>();
  for (const { rows } of view.groups) {
    for (const row of rows) remaining.set(rowKey(row.entry.reference), row);
  }
  const agents: SidebarAgent[] = [];
  function add({ entry, helpers }: InboxRow, place: SidebarAgent["place"], withoutTab: boolean) {
    agents.push(
      agentOf(
        entry,
        place,
        withoutTab,
        helpers.map((helper) => ({ ...agentOf(helper, place, false, []), helper })),
      ),
    );
  }
  for (const { environmentId, spaces } of places) {
    for (const { coreId, spaceId, name, terminals } of spaces) {
      for (const terminalId of terminals) {
        const key = rowKey({ environmentId, coreId, terminalId });
        const row = remaining.get(key);
        if (!row) continue;
        remaining.delete(key);
        add(row, { key: `space:${environmentId}:${coreId}:${spaceId}`, name }, false);
      }
    }
  }
  for (const row of remaining.values()) {
    const { environmentId, coreId } = row.entry.reference;
    const known = places.find((computer) => computer.environmentId === environmentId);
    const withoutTab = Boolean(known?.layouts?.[coreId]);
    const name = entryFolder(row.entry) || view.computerNames.get(environmentId) || "Computer";
    add(row, { key: `folder:${environmentId}:${coreId}:${name}`, name }, withoutTab);
  }
  return agents;
}
