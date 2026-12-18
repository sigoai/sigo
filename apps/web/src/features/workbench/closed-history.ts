import { closedSpaceSchema, type LayoutNode, type LayoutSnapshot } from "@sigo/layout/contract";
import { createPersistedStore, type PersistedStore } from "@sigo/state";
import { z } from "zod";

import { registerEnvironmentDisconnectListener } from "../environment/environment-disconnect-hooks.ts";
import {
  localPreferenceStorage,
  tabPreferenceStorage,
} from "../preferences/local-preference-storage.ts";
import { paneTerminals } from "./tab-status.ts";

// Undo history for closes that kept their programs running (Design Decision 0152). Each entry holds the layout around the
// closed Pane or Tab before the close, so the Host daemon can put it back exactly. Only closes made in this window count.

export const CLOSED_HISTORY_LIMIT = 20;

const closedEntrySchema = z.object({
  /** Doubles as the restore intent id, so pressing again after a lost reply never adds a second copy. */
  id: z.uuid(),
  environmentId: z.string().min(1),
  coreId: z.string().min(1),
  kind: z.enum(["pane", "tab"]),
  name: z.string(),
  /** Whether the close left at least one terminal running; a File pane has none. */
  running: z.boolean(),
  space: closedSpaceSchema,
  paneId: z.string().optional(),
  spaceIndex: z.number().int().nonnegative(),
  tabIndex: z.number().int().nonnegative(),
  sharedTerminals: z.array(z.string()),
});
export type ClosedEntry = z.infer<typeof closedEntrySchema>;
export type ClosedHistory = PersistedStore<ClosedEntry[]>;

const EMPTY: ClosedEntry[] = [];

const shared = {
  schema: z.array(closedEntrySchema).max(CLOSED_HISTORY_LIMIT),
  defaultValue: EMPTY,
  version: 1,
};

// Desktop has one main window whose history must survive an app restart. On Web each browser tab is its own window.
const desktopHistory = createPersistedStore<ClosedEntry[]>({
  ...shared,
  key: { name: "sigo:closed-history", medium: "localStorage", retention: "environment" },
  storage: localPreferenceStorage,
});
const browserTabHistory = createPersistedStore<ClosedEntry[]>({
  ...shared,
  key: { name: "sigo:tab-closed-history", medium: "sessionStorage", retention: "environment" },
  storage: tabPreferenceStorage,
});

export function closedHistory(desktop: boolean): ClosedHistory {
  return desktop ? desktopHistory : browserTabHistory;
}

/** Adds a close. When storage is full, older entries give way; returns false if even this one cannot be kept. */
export function rememberClosed(history: ClosedHistory, entry: ClosedEntry): boolean {
  const entries = [...history.getState(), entry].slice(-CLOSED_HISTORY_LIMIT);
  for (const kept of [entries, [entry]]) {
    try {
      history.setState(kept);
      return true;
    } catch {
      // Storage is full or unavailable: try again with only the newest close.
    }
  }
  return false;
}

/** Keeps only matching entries; a storage failure leaves the previous history, which a later press resolves. */
export function retainClosed(history: ClosedHistory, keep: (entry: ClosedEntry) => boolean): void {
  const entries = history.getState();
  const kept = entries.filter(keep);
  if (kept.length === entries.length) return;
  try {
    history.setState(kept);
  } catch {
    // Reopening an entry twice is harmless, so a stale history only costs an extra key press.
  }
}

/** Drops a computer's entries when this device disconnects from it. */
export function forgetClosedOn(environmentId: string): void {
  for (const history of [desktopHistory, browserTabHistory])
    retainClosed(history, (entry) => entry.environmentId !== environmentId);
}

registerEnvironmentDisconnectListener(forgetClosedOn);

function leafTerminals(node: LayoutNode, paneId: string | undefined): string[] {
  if (paneId === undefined || node.id === paneId) return paneTerminals(node);
  if (node.type !== "row" && node.type !== "column") return [];
  return (node.children ?? []).flatMap((child) => leafTerminals(child, paneId));
}

/** What a close is about to remove, read from the layout before the close. */
export function captureClosed(
  layout: LayoutSnapshot,
  target: { spaceId: string; tabId: string; paneId?: string },
): Pick<
  ClosedEntry,
  "space" | "paneId" | "spaceIndex" | "tabIndex" | "sharedTerminals" | "running"
> | null {
  const spaceIndex = layout.spaces.findIndex(({ id }) => id === target.spaceId);
  const space = layout.spaces[spaceIndex];
  const tabIndex = space?.tabs.findIndex(({ id }) => id === target.tabId) ?? -1;
  const tab = space?.tabs[tabIndex];
  if (!space || !tab) return null;
  const closing = leafTerminals(tab.root, target.paneId);
  const remaining = layout.spaces.flatMap(({ tabs }) =>
    tabs.flatMap(({ root }) => paneTerminals(root)),
  );
  for (const address of closing) remaining.splice(remaining.indexOf(address), 1);
  return {
    space: { ...space, tabs: [tab] },
    ...(target.paneId !== undefined && { paneId: target.paneId }),
    spaceIndex,
    tabIndex,
    sharedTerminals: [...new Set(closing)].filter((address) => remaining.includes(address)),
    running: closing.length > 0,
  };
}

const pendingCloses = new Set<Promise<void>>();
const PENDING_CLOSE_TIMEOUT_MS = 5_000;

/** Marks a close as sent. Undo waits for it, so a quick undo reopens this close and not the one before it. */
export function beginClose(): () => void {
  let resolve: (() => void) | undefined;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  const timer = setTimeout(settle, PENDING_CLOSE_TIMEOUT_MS);
  function settle() {
    clearTimeout(timer);
    pendingCloses.delete(promise);
    resolve?.();
  }
  pendingCloses.add(promise);
  return settle;
}

export function hasPendingClose(): boolean {
  return pendingCloses.size > 0;
}

export async function pendingClosesSettled(): Promise<void> {
  await Promise.all(pendingCloses);
}
