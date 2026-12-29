// The Space of every agent in the list. The Inbox does not know it, so it is read from the layouts of the computers.
import { computerSpaces, type LayoutView } from "@sigo/layout/client";
import { paneTerminals } from "@sigo/layout/contract";
import { queryKeys } from "@sigo/state/react";
import { skipToken, useQueries, type SkipToken } from "@tanstack/react-query";

import { agentKey } from "../account/computer-tree.ts";
import { layoutSpace } from "../account/space-views.ts";
import { useComputerLayouts } from "../account/use-computer-layouts.ts";
import type { EnvironmentConnection } from "../environment/connection.ts";
import { relayConnectionFor } from "../environment/relay.ts";
import type { ComputerInbox } from "./account-inbox-feed.ts";
import type { SpaceOf, TerminalSpace } from "./terminals-view.ts";

function coreIdsOf({ inbox }: ComputerInbox): string[] {
  return [...new Set(inbox?.entries.map(({ reference }) => reference.coreId))].toSorted();
}

/**
 * Reads what `TerminalLayouts` keeps up to date.
 * shortcut: a Space is counted within the cores that have an agent, so its mark can differ from the desktop on a
 * computer with several cores; count over the directory once the sheet of Spaces (IOSSpaces) reads it.
 */
export function useTerminalSpaces(service: URL, inboxes: readonly ComputerInbox[]): SpaceOf {
  const wanted = inboxes.flatMap((inbox) =>
    coreIdsOf(inbox).map((coreId) => ({ environmentId: inbox.computer.id, coreId })),
  );
  const layouts = useQueries({
    queries: wanted.map(({ environmentId, coreId }) => ({
      queryKey: queryKeys.environment(
        relayConnectionFor(service, environmentId).id,
        "layout",
        coreId,
      ),
      queryFn: skipToken as SkipToken | (() => LayoutView),
    })),
  });
  const spaces = new Map<string, TerminalSpace>();
  for (const { computer } of inboxes) {
    const environmentId = computer.id;
    const cores = wanted.flatMap((core, at) =>
      core.environmentId === environmentId
        ? [{ core: { coreId: core.coreId, name: "", terminals: [] }, layout: layouts[at]?.data }]
        : [],
    );
    const rows = computerSpaces(
      cores.map(({ core }) => core),
      cores.map(({ layout }) => layout),
    );
    for (const [index, { coreId, spaceId, name }] of rows.entries()) {
      const placed = layoutSpace(cores.find(({ core }) => core.coreId === coreId)?.layout, spaceId);
      if (!placed) continue;
      const key = JSON.stringify([environmentId, coreId, spaceId]);
      for (const terminalId of paneTerminals(placed))
        spaces.set(agentKey({ environmentId, coreId, terminalId }), {
          key,
          name,
          index,
          environmentId,
        });
    }
  }
  return ({ reference }) => spaces.get(agentKey(reference));
}

/** Follows the layouts of the computers that have an agent, while the list is on the screen. */
export function TerminalLayouts({
  service,
  inboxes,
  live,
}: {
  readonly service: URL;
  readonly inboxes: readonly ComputerInbox[];
  readonly live: boolean;
}) {
  return inboxes
    .filter((inbox) => coreIdsOf(inbox).length > 0)
    .map((inbox) => (
      <ComputerLayoutFeed
        key={inbox.computer.id}
        connection={relayConnectionFor(service, inbox.computer.id)}
        coreIds={coreIdsOf(inbox)}
        live={live && inbox.connected}
      />
    ));
}

function ComputerLayoutFeed({
  connection,
  coreIds,
  live,
}: {
  readonly connection: EnvironmentConnection;
  readonly coreIds: readonly string[];
  readonly live: boolean;
}) {
  useComputerLayouts(
    connection,
    coreIds.map((coreId) => ({ coreId })),
    live,
  );
  return null;
}
