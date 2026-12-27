import type { QueryClient } from "@tanstack/react-query";

import type { ConnectionGrantLevel, ListConnectorsResponse } from "../contract.ts";
import { withGrant } from "./connection-list.ts";

export interface GrantChange {
  readonly botId: string;
  readonly connectionId: string;
  readonly level: ConnectionGrantLevel;
}

/** The changes of one list that the computer has not answered yet. */
interface OpenChanges {
  /** The list with what the computer confirmed. A failed change goes back to it. */
  confirmed: ListConnectorsResponse;
  readonly open: Set<GrantChange>;
}

const lists = new WeakMap<QueryClient, Map<string, OpenChanges>>();

function show(
  queryClient: QueryClient,
  listKey: readonly unknown[],
  { confirmed, open }: OpenChanges,
) {
  queryClient.setQueryData(
    listKey,
    [...open].reduce(
      (data, { botId, connectionId, level }) => withGrant(data, botId, connectionId, level),
      confirmed,
    ),
  );
}

/**
 * Shows a change before the computer has answered. Returns what ends it: `kept` says whether the
 * computer made the change, and the result whether no other change is open.
 */
export function openGrantChange(
  queryClient: QueryClient,
  listKey: readonly unknown[],
  change: GrantChange,
): (kept: boolean) => boolean {
  const ofClient = lists.get(queryClient) ?? new Map<string, OpenChanges>();
  lists.set(queryClient, ofClient);
  const id = JSON.stringify(listKey);
  const data = queryClient.getQueryData<ListConnectorsResponse>(listKey);
  const changes = ofClient.get(id) ?? (data && { confirmed: data, open: new Set() });
  // Nothing is on screen that could show it.
  if (!changes) return () => true;
  ofClient.set(id, changes);
  changes.open.add(change);
  show(queryClient, listKey, changes);

  return (kept) => {
    const { botId, connectionId, level } = change;
    if (kept) changes.confirmed = withGrant(changes.confirmed, botId, connectionId, level);
    changes.open.delete(change);
    show(queryClient, listKey, changes);
    if (changes.open.size > 0) return false;
    ofClient.delete(id);
    return true;
  };
}
