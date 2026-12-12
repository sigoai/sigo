import type { EnvironmentDirectory } from "@sigo/environment/contract";
import type { RemoteAccessScope } from "@sigo/state/react";

import {
  terminalInputStorage,
  type TerminalInputPane,
  type TerminalInputStorage,
} from "./storage/terminal-input-storage.ts";
import { terminalDrafts, type TerminalDraftStore } from "./terminal-drafts.ts";
import { terminalHistory, type TerminalHistoryStore } from "./terminal-history.ts";
import { terminalInputWays, type TerminalInputWayStore } from "./terminal-input-way.ts";

// A pane is closed once a fresh directory lists its core without it (SIGO-716): its stored draft and send history
// go with it, and so does its remembered way of typing (SIGO-717). A core that is missing or still reconciling (`stale` / `syncing`) proves nothing, so its panes stay.

/** Stored panes that `directory` shows as closed. */
export function closedPanes(
  directory: EnvironmentDirectory,
  panes: readonly TerminalInputPane[],
): TerminalInputPane[] {
  if (directory.freshness !== undefined && directory.freshness !== "fresh") return [];
  const live = new Map<string, Set<string>>();
  for (const core of directory.cores) {
    if (core.freshness !== undefined && core.freshness !== "fresh") continue;
    live.set(core.coreId, new Set(core.terminals.map((terminal) => terminal.address)));
  }
  return panes.filter((pane) => {
    const addresses = live.get(pane.coreId);
    return addresses !== undefined && !addresses.has(pane.address);
  });
}

/**
 * Clears the draft (memory and device), send history, and way of typing of every pane in `scope` that
 * `directory` shows closed.
 */
export function forgetClosedPanes(
  scope: RemoteAccessScope,
  directory: EnvironmentDirectory,
  stores: {
    storage: Pick<TerminalInputStorage, "listPanes">;
    drafts: Pick<TerminalDraftStore, "clearTerminal">;
    history: Pick<TerminalHistoryStore, "forget">;
    inputWays: Pick<TerminalInputWayStore, "panes" | "forget">;
  } = {
    storage: terminalInputStorage,
    drafts: terminalDrafts,
    history: terminalHistory,
    inputWays: terminalInputWays,
  },
): void {
  let stored: readonly TerminalInputPane[] = [];
  try {
    stored = stores.storage.listPanes(scope);
  } catch {
    // Unreadable device storage: its panes are tried again on the next directory change.
  }
  const panes = new Map<string, TerminalInputPane>();
  for (const pane of [...stored, ...stores.inputWays.panes(scope)])
    panes.set(JSON.stringify([pane.scope, pane.coreId, pane.address]), pane);
  for (const pane of closedPanes(directory, [...panes.values()])) {
    const target = {
      serviceOrigin: pane.scope.origin,
      environmentId: pane.scope.environmentId,
      reference: {
        environmentId: directory.environmentId,
        coreId: pane.coreId,
        address: pane.address,
      },
    };
    stores.drafts.clearTerminal(target);
    stores.history.forget(target);
    stores.inputWays.forget(target);
  }
}

/** Addresses of fresh cores, as a stable string that only changes when panes open or close. */
export function livePaneSignature(directory: EnvironmentDirectory | undefined): string {
  if (!directory || (directory.freshness !== undefined && directory.freshness !== "fresh"))
    return "";
  return JSON.stringify(
    directory.cores
      .filter((core) => core.freshness === undefined || core.freshness === "fresh")
      .map(
        (core) =>
          `${core.coreId}\n${core.terminals
            .map((terminal) => terminal.address)
            .sort()
            .join("\n")}`,
      )
      .sort(),
  );
}
