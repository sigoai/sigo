import { createStore } from "@sigo/state";
import { useStore } from "@sigo/state/react";
import type { Workspace } from "@sigo/workspaces/contract";
import type { WorkspaceSyncSession } from "@sigo/workspaces/headless";

// Lightweight bridge between the mounted WorkspaceTasksSyncProvider (inside WorkspacesView)
// and the sidebar CommandPalette (`Cmd+K`, sibling inside DeskShell) so `DeskTaskSearch` reads
// the active Workspace's local replica synchronously and offline with zero extra network calls.

export interface ActiveWorkspaceTasksBridgeState {
  readonly workspace: Workspace;
  readonly session: WorkspaceSyncSession;
  readonly canMutate: boolean;
  readonly openNewTask: (initialTitle?: string) => void;
}

const activeWorkspaceTasksStore = createStore<{
  readonly active: ActiveWorkspaceTasksBridgeState | null;
}>(() => ({
  active: null,
}));

/** Registers the active Workspace sync session while WorkspacesView is mounted. */
export function setActiveWorkspaceTasksBridge(next: ActiveWorkspaceTasksBridgeState | null): void {
  activeWorkspaceTasksStore.setState({ active: next });
}

/** Clears the active Workspace bridge only if it still points to `session`. */
export function clearActiveWorkspaceTasksBridge(session: WorkspaceSyncSession): void {
  if (activeWorkspaceTasksStore.getState().active?.session === session) {
    activeWorkspaceTasksStore.setState({ active: null });
  }
}

/** Subscribes to the currently open Workspace's Tasks session, or `null` outside Workspaces. */
export function useActiveWorkspaceTasksBridge(): ActiveWorkspaceTasksBridgeState | null {
  return useStore(activeWorkspaceTasksStore, (state) => state.active);
}
