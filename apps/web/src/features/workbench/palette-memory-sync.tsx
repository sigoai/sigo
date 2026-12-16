import { authorizeOwners, itemRefKey, type ItemRef } from "@sigo/commands";
import { documentsCollectionDescriptor } from "@sigo/documents/client";
import { findLinkedDocument, type WorkspaceDocumentListItem } from "@sigo/documents/contract";
import { createStore } from "@sigo/state";
import { useStore } from "@sigo/state/react";
import { projectsCollectionDescriptor } from "@sigo/workspaces/client";
import { findLinkedProject, type WorkspaceProject } from "@sigo/workspaces/contract";
import { useSearch } from "@tanstack/react-router";
import { useEffect, useRef } from "react";

import { settingsParamSchema } from "../settings/settings-links.ts";
import {
  useActiveWorkspaceTasksBridge,
  useCollectionRows,
  useTaskPaletteSource,
} from "../tasks/index.ts";
import {
  useCachedWorkspaceList,
  useCachedWorkspaceMembershipList,
} from "../workspaces/workspaces-api.ts";
import { workspaceBrowserSearchSchema } from "../workspaces/workspaces-links.ts";
import { useComputerFilter } from "./computer-filter-preference.ts";
import type { Computer } from "./computers.ts";
import { usePaletteAccount, type PaletteAccount } from "./palette-account.ts";
import { paletteDestinations, type PaletteDestinations } from "./palette-destination.ts";
import { forgetRawEmailPaletteFavorites } from "./palette-favorites.ts";
import {
  reconcilePaletteMemory,
  recordPaletteVisit,
  retainPaletteAccount,
} from "./palette-memory-storage.ts";
import { useWorkbench } from "./workbench-context.ts";
import { useDisplayedPosition } from "./workbench-position.ts";

// Recent is recorded where navigation happens, not in the palette (ADR-0065): whatever moved the user (sidebar, Inbox,
// a link, the palette), each Palette item shown now (see palette-destination.ts) becomes one visit once it has settled. Intermediate route and focus
// updates within that settle time, repeats of the same destination, and Commands that leave it unchanged record nothing.

/** A destination must stay shown this long to count as a visit, so one navigation's intermediate updates record once. */
const VISIT_SETTLE_MS = 300;
const EMPTY_PROJECTS: readonly WorkspaceProject[] = [];
const EMPTY_DOCUMENTS: readonly WorkspaceDocumentListItem[] = [];

const destinationStore = createStore<{ readonly current: string | undefined }>(() => ({
  current: undefined,
}));

/** Visits still settling, at most one per destination channel. */
const pending = new Set<{
  readonly record: () => void;
  readonly timer: ReturnType<typeof setTimeout>;
}>();

/** Serialized ref of the destination shown now; the empty palette leaves it out of Recent. */
export function useCurrentDestination(): string | undefined {
  return useStore(destinationStore, ({ current }) => current);
}

/** Records destinations that are still settling, so the palette opened right after a navigation sees them. */
export function flushPaletteVisit(): void {
  const settling = [...pending];
  pending.clear();
  for (const { record, timer } of settling) {
    clearTimeout(timer);
    record();
  }
}

function useDestinations(selectedBotId: string | undefined): PaletteDestinations {
  const { environmentId } = useWorkbench();
  const position = useDisplayedPosition(true);
  const search = useSearch({ strict: false });
  const tasks = useTaskPaletteSource(false);
  const workspaceList = useCachedWorkspaceList();
  const activeWorkspace = useActiveWorkspaceTasksBridge();
  const projects = useCollectionRows(
    activeWorkspace?.session ?? null,
    (session) => session.getCollection(projectsCollectionDescriptor),
    EMPTY_PROJECTS,
  );
  const documents = useCollectionRows(
    activeWorkspace?.session ?? null,
    (session) => session.getCollection(documentsCollectionDescriptor),
    EMPTY_DOCUMENTS,
  );
  const { filter } = useComputerFilter();
  return paletteDestinations({
    selectedBot: selectedBotId ? { environmentId, botId: selectedBotId } : undefined,
    workspaces: workspaceBrowserSearchSchema.parse(search),
    workspaceList,
    taskReplica: { workspaceId: tasks.workspaceId, taskId: tasks.taskId },
    projectReplica: activeWorkspace
      ? {
          workspaceId: activeWorkspace.workspace.id,
          projectId: (reference) => findLinkedProject(projects, reference)?.id,
        }
      : undefined,
    documentReplica: activeWorkspace
      ? {
          workspaceId: activeWorkspace.workspace.id,
          documentId: (reference) => findLinkedDocument(documents, reference)?.id,
        }
      : undefined,
    space: position && {
      environmentId: position.environmentId,
      coreId: position.coreId,
      spaceId: position.spaceId,
    },
    settings: settingsParamSchema.parse(search.settings),
    computerFilter: filter,
  });
}

/**
 * Records one visit once `destination` has stayed shown for the settle time; a repeat of the latest visit records
 * nothing. With `onlyChanges`, the value found on mount is no visit (a filter restored on app start is no navigation).
 */
function useRecordVisit(
  destination: ItemRef | undefined,
  account: PaletteAccount | undefined,
  onlyChanges = false,
): void {
  const key = destination && itemRefKey(destination);
  const origin = account?.origin;
  const accountId = account?.accountId;
  const seen = useRef<{ readonly key: string | undefined } | undefined>(undefined);
  useEffect(() => {
    const previous = seen.current;
    seen.current = { key };
    if (onlyChanges && (!previous || previous.key === key)) return;
    if (!destination || origin === undefined || accountId === undefined) return;
    const record = () => recordPaletteVisit({ origin, accountId }, destination, Date.now());
    const entry = {
      record,
      timer: setTimeout(() => {
        pending.delete(entry);
        record();
      }, VISIT_SETTLE_MS),
    };
    pending.add(entry);
    return () => {
      clearTimeout(entry.timer);
      pending.delete(entry);
    };
    // The ref object changes every render; its serialized key is the destination's identity.
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- keyed by the destination key, not by object identity
  }, [key, origin, accountId, onlyChanges]);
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
  const destinations = useDestinations(selectedBotId);
  const memberships = useCachedWorkspaceMembershipList();
  const origin = account?.origin;
  const accountId = account?.accountId;
  // The palette leaves out of Recent what is shown now: the Settings page over the main area, else the main area.
  const current = destinations.settings ?? destinations.main ?? destinations.computer;
  const currentKey = current && itemRefKey(current);
  useEffect(() => {
    destinationStore.setState({ current: currentKey });
  }, [currentKey]);
  useRecordVisit(destinations.main, account);
  useRecordVisit(destinations.settings, account);
  useRecordVisit(destinations.computer, account, true);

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
