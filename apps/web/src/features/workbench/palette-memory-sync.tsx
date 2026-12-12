import { authorizeOwners, itemRefKey, type ItemRef } from "@sigo/commands";
import { createStore } from "@sigo/state";
import { useStore } from "@sigo/state/react";
import { useSearch } from "@tanstack/react-router";
import { useEffect } from "react";

import { useTaskPaletteSource } from "../tasks/index.ts";
import { useCachedWorkspaceMembershipList } from "../workspaces/workspaces-api.ts";
import type { Computer } from "./computers.ts";
import { usePaletteAccount } from "./palette-account.ts";
import { forgetRawEmailPaletteFavorites } from "./palette-favorites.ts";
import {
  reconcilePaletteMemory,
  recordPaletteVisit,
  retainPaletteAccount,
} from "./palette-memory-storage.ts";
import { useWorkbench } from "./workbench-context.ts";
import { useDisplayedPosition } from "./workbench-position.ts";

// Recent is recorded where navigation happens, not in the palette (ADR-0065): whatever moved the user (sidebar, Inbox,
// a link, the palette), the destination shown now becomes one visit once it has settled. Intermediate route and focus
// updates within that settle time, repeats of the same destination, and Commands that leave it unchanged record nothing.

/** A destination must stay shown this long to count as a visit, so one navigation's intermediate updates record once. */
const VISIT_SETTLE_MS = 300;

const destinationStore = createStore<{ readonly current: string | undefined }>(() => ({
  current: undefined,
}));

let pending:
  | { readonly record: () => void; readonly timer: ReturnType<typeof setTimeout> }
  | undefined;

/** Serialized ref of the destination shown now; the empty palette leaves it out of Recent. */
export function useCurrentDestination(): string | undefined {
  return useStore(destinationStore, ({ current }) => current);
}

/** Records a destination that is still settling, so the palette opened right after a navigation sees it. */
export function flushPaletteVisit(): void {
  if (!pending) return;
  clearTimeout(pending.timer);
  const { record } = pending;
  pending = undefined;
  record();
}

function useDestination(selectedBotId: string | undefined): ItemRef | undefined {
  const { environmentId } = useWorkbench();
  const position = useDisplayedPosition(true);
  const search = useSearch({ strict: false });
  const tasks = useTaskPaletteSource();
  if (selectedBotId) return { kind: "bot", environmentId, botId: selectedBotId };
  if (search.workspaces) {
    const taskId = search.task ? tasks.taskId(search.task) : undefined;
    const task = tasks.items.find(({ ref }) => ref.kind === "task" && ref.taskId === taskId);
    return task?.ref;
  }
  if (!position) return undefined;
  return {
    kind: "space",
    environmentId: position.environmentId,
    coreId: position.coreId,
    spaceId: position.spaceId,
  };
}

/**
 * Keeps Palette memory in step with navigation and authorization: records settled destinations, drops another
 * account's memory on account switch, and reconciles once per app start against the settled computer list and
 * Workspace memberships.
 */
export function PaletteMemorySync({
  computers,
  settled,
  selectedBotId,
}: {
  computers: readonly Computer[];
  /** The computer list has loaded, so reconciliation never drops a computer that is merely still loading. */
  settled: boolean;
  selectedBotId: string | undefined;
}) {
  const account = usePaletteAccount();
  const destination = useDestination(selectedBotId);
  const memberships = useCachedWorkspaceMembershipList();
  const destinationKey = destination && itemRefKey(destination);
  const origin = account?.origin;
  const accountId = account?.accountId;

  useEffect(() => {
    destinationStore.setState({ current: destinationKey });
    if (!destination || origin === undefined || accountId === undefined) return;
    const record = () => recordPaletteVisit({ origin, accountId }, destination, Date.now());
    const timer = setTimeout(() => {
      pending = undefined;
      record();
    }, VISIT_SETTLE_MS);
    pending = { record, timer };
    return () => {
      clearTimeout(timer);
      if (pending?.timer === timer) pending = undefined;
    };
    // The ref object changes every render; its serialized key is the destination's identity.
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- keyed by destinationKey, not by object identity
  }, [destinationKey, origin, accountId]);

  useEffect(() => {
    if (origin === undefined || accountId === undefined) return;
    retainPaletteAccount({ origin, accountId });
    forgetRawEmailPaletteFavorites(origin);
  }, [origin, accountId]);

  const environmentIds = computers.map(({ environmentId }) => environmentId);
  const reconcileKey =
    settled && origin !== undefined && accountId !== undefined
      ? JSON.stringify([origin, accountId])
      : undefined;
  useEffect(() => {
    if (reconcileKey === undefined || origin === undefined || accountId === undefined) return;
    if (reconciled.has(reconcileKey)) return;
    reconciled.add(reconcileKey);
    const listed = authorizeOwners({ environmentIds, workspaceIds: memberships ?? [] });
    // Workspace entries are only reconciled once memberships are known; until then they stay.
    reconcilePaletteMemory({ origin, accountId }, (owner) =>
      memberships === undefined && owner.startsWith("workspace:") ? true : listed(owner),
    );
    // Runs once per account and page load, with the authorization known at that moment.
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- reconciliation is a one-shot start-up step
  }, [reconcileKey]);
  return null;
}

const reconciled = new Set<string>();
