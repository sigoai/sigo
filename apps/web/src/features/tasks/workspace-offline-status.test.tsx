import { TASK_SYNC_COLLECTIONS } from "@sigo/tasks/client";
import {
  DEFAULT_TASK_STATUSES,
  TASKS_COLLECTION,
  TASK_STATUSES_COLLECTION,
} from "@sigo/tasks/contract";
import type { Workspace, WorkspaceMember } from "@sigo/workspaces/contract";
import { openWorkspaceSyncSession, type WorkspaceSyncSession } from "@sigo/workspaces/headless";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { WorkspaceOfflineStatus } from "./workspace-sync-status.tsx";
import {
  WorkspaceTasksSyncProvider,
  useWorkspaceTasksSession,
} from "./workspace-tasks-sync-context.tsx";

const NOW = Date.UTC(2026, 11, 14, 12, 0, 0);

const WORKSPACE: Workspace = {
  id: "ws-pay",
  name: "Payments",
  key: "PAY",
  address: "pay",
  formerAddresses: [],
  color: "tile-1",
  role: "owner",
  memberCount: 2,
  membersCanInvite: true,
  canInvite: true,
  version: 1,
  createdAt: NOW - 86_400_000,
  updatedAt: NOW - 86_400_000,
};

const MEMBERS: readonly WorkspaceMember[] = [
  {
    accountId: "acc-leen",
    name: "Leen",
    role: "owner",
    joinedAt: NOW - 86_400_000,
    via: "created",
    you: true,
  },
];

const sessions: WorkspaceSyncSession[] = [];

afterEach(() => {
  cleanup();
  while (sessions.length > 0) {
    sessions.pop()?.close();
  }
});

async function createSyncedSession(): Promise<WorkspaceSyncSession> {
  const session = openWorkspaceSyncSession({
    workspaceId: WORKSPACE.id,
    serviceOrigin: "https://api.sigo.sh",
    getToken: () => "test-token",
    collections: TASK_SYNC_COLLECTIONS,
    indexedDB: null,
    broadcastChannel: null,
    autoReconnect: false,
    connectWebSocket: () => new Promise(() => undefined),
    storage: {
      loadInitialState: async () => ({
        seq: 1,
        workspaceKey: WORKSPACE.key,
        role: "owner",
        collections: {
          [TASK_STATUSES_COLLECTION]: DEFAULT_TASK_STATUSES,
          [TASKS_COLLECTION]: [],
        },
      }),
      saveSnapshot: async () => undefined,
      saveDelta: async () => undefined,
      clear: async () => undefined,
    },
  });
  sessions.push(session);
  await session.localReady;
  return session;
}

function CollabPendingDriver({
  roomId,
  count,
}: {
  readonly roomId: string;
  readonly count: number;
}) {
  const { setCollabPendingCount } = useWorkspaceTasksSession();
  return (
    <button type="button" onClick={() => setCollabPendingCount(roomId, count)}>
      Apply pending
    </button>
  );
}

describe("WorkspaceOfflineStatus", () => {
  it("stays hidden when online and synced with zero pending changes", async () => {
    const session = await createSyncedSession();
    render(
      <WorkspaceTasksSyncProvider
        workspace={WORKSPACE}
        members={MEMBERS}
        sessionOverride={session}
        initialOffline={false}
        initialPendingCount={0}
      >
        <WorkspaceOfflineStatus />
      </WorkspaceTasksSyncProvider>,
    );
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("renders quiet online pending status without Offline prefix (DeskWorkspaceBar pending=true)", async () => {
    const session = await createSyncedSession();
    const { rerender } = render(
      <WorkspaceTasksSyncProvider
        workspace={WORKSPACE}
        members={MEMBERS}
        sessionOverride={session}
        initialOffline={false}
        initialPendingCount={1}
      >
        <WorkspaceOfflineStatus />
      </WorkspaceTasksSyncProvider>,
    );

    const status1 = screen.getByRole("status");
    expect(status1).toHaveAttribute("data-state", "pending");
    expect(status1).toHaveTextContent("1 change pending");
    expect(status1.textContent).not.toContain("Offline");

    rerender(
      <WorkspaceTasksSyncProvider
        workspace={WORKSPACE}
        members={MEMBERS}
        sessionOverride={session}
        initialOffline={false}
        initialPendingCount={3}
      >
        <WorkspaceOfflineStatus />
      </WorkspaceTasksSyncProvider>,
    );
    expect(screen.getByRole("status")).toHaveTextContent("3 changes pending");
  });

  it("renders Offline and Offline · N changes pending when offline", async () => {
    const session = await createSyncedSession();
    const { rerender } = render(
      <WorkspaceTasksSyncProvider
        workspace={WORKSPACE}
        members={MEMBERS}
        sessionOverride={session}
        initialOffline={true}
        initialPendingCount={0}
      >
        <WorkspaceOfflineStatus />
      </WorkspaceTasksSyncProvider>,
    );
    const offlineZero = screen.getByRole("status");
    expect(offlineZero).toHaveAttribute("data-state", "offline");
    expect(offlineZero).toHaveTextContent("Offline");

    rerender(
      <WorkspaceTasksSyncProvider
        workspace={WORKSPACE}
        members={MEMBERS}
        sessionOverride={session}
        initialOffline={true}
        initialPendingCount={3}
      >
        <WorkspaceOfflineStatus />
      </WorkspaceTasksSyncProvider>,
    );
    expect(screen.getByRole("status")).toHaveTextContent("Offline \u00B7 3 changes pending");
  });

  it("aggregates active Document collab pending count into the top bar while online", async () => {
    const session = await createSyncedSession();
    const { rerender } = render(
      <WorkspaceTasksSyncProvider workspace={WORKSPACE} members={MEMBERS} sessionOverride={session}>
        <WorkspaceOfflineStatus />
        <CollabPendingDriver roomId="document-body:doc-1" count={2} />
      </WorkspaceTasksSyncProvider>,
    );

    expect(screen.queryByRole("status")).toBeNull();

    act(() => {
      screen.getByRole("button", { name: "Apply pending" }).click();
    });
    const pending = screen.getByRole("status");
    expect(pending).toHaveAttribute("data-state", "pending");
    expect(pending).toHaveTextContent("2 changes pending");

    rerender(
      <WorkspaceTasksSyncProvider workspace={WORKSPACE} members={MEMBERS} sessionOverride={session}>
        <WorkspaceOfflineStatus />
        <CollabPendingDriver roomId="document-body:doc-1" count={0} />
      </WorkspaceTasksSyncProvider>,
    );
    act(() => {
      screen.getByRole("button", { name: "Apply pending" }).click();
    });
    expect(screen.queryByRole("status")).toBeNull();
  });
});
