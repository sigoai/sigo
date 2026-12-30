import type { EnvironmentDirectory } from "@sigo/environment/contract";
import type { RemoteAccessScope } from "@sigo/state/react";

import {
  terminalInputStorage,
  type TerminalInputPane,
  type TerminalInputStorage,
} from "./storage/terminal-input-storage.ts";
import { terminalDrafts, type TerminalDraftStore } from "./terminal-drafts.ts";
import { terminalHistory, type TerminalHistoryStore } from "./terminal-history.ts";
import {
  terminalMessageBoxes,
  type TerminalMessageBoxStore,
} from "./terminal-message-box-state.ts";
import { inputPaneKey, normalizeScope, terminalInputTarget } from "./terminal-pane-key.ts";
import { terminalPictures, type TerminalPictureStore } from "./terminal-pictures.ts";

// A pane is closed once a fresh directory lists its core without it (SIGO-716): its stored draft and send history
// go with it, and so do the pictures in its message box and whether it was open. A core that is missing or still reconciling (`stale` / `syncing`) proves nothing, so its panes stay.

function listedTerminals(directory: EnvironmentDirectory) {
  const live = new Map<string, Set<string>>();
  for (const core of directory.cores) {
    if (core.freshness !== undefined && core.freshness !== "fresh") continue;
    live.set(core.coreId, new Set(core.terminals.map((terminal) => terminal.terminalId)));
  }
  return live;
}

/**
 * Clears the draft (memory and device), send history, and message box of every pane in `scope` that
 * `directory` shows closed.
 */
export function forgetClosedPanes(
  written: RemoteAccessScope,
  directory: EnvironmentDirectory,
  stores: {
    storage: Pick<TerminalInputStorage, "listPanes">;
    drafts: Pick<TerminalDraftStore, "clearTerminal" | "markListed" | "awaitingListing">;
    history: Pick<TerminalHistoryStore, "forget">;
    messageBoxes: Pick<TerminalMessageBoxStore, "panes" | "forget">;
    pictures: Pick<TerminalPictureStore, "panes" | "forget">;
  } = {
    storage: terminalInputStorage,
    drafts: terminalDrafts,
    history: terminalHistory,
    messageBoxes: terminalMessageBoxes,
    pictures: terminalPictures,
  },
): void {
  if (directory.freshness !== undefined && directory.freshness !== "fresh") return;
  const live = listedTerminals(directory);
  const scope = normalizeScope(written);
  let stored: readonly TerminalInputPane[] = [];
  try {
    stored = stores.storage.listPanes(scope);
  } catch {
    // Unreadable device storage: its panes are tried again on the next directory change.
  }
  const panes = new Map<string, TerminalInputPane>();
  for (const pane of [
    ...stored,
    ...stores.messageBoxes.panes(scope),
    ...stores.pictures.panes(scope),
  ])
    panes.set(inputPaneKey(pane), pane);
  for (const pane of panes.values()) {
    const addresses = live.get(pane.coreId);
    if (!addresses) continue;
    const target = terminalInputTarget(pane);
    if (addresses.has(pane.address)) {
      stores.drafts.markListed(target);
      continue;
    }
    if (stores.drafts.awaitingListing(target)) continue;
    stores.drafts.clearTerminal(target);
    stores.history.forget(target);
    stores.messageBoxes.forget(target);
    stores.pictures.forget(target);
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
            .map((terminal) => terminal.terminalId)
            .sort()
            .join("\n")}`,
      )
      .sort(),
  );
}
