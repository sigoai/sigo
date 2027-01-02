import { documentsCollectionDescriptor } from "@sigo/documents/client";
import {
  DOCUMENTS_COLLECTION,
  createWorkspaceDocumentListItem,
  type DocumentBacklinkItem,
} from "@sigo/documents/contract";
import { queryKeys } from "@sigo/state/react";
import { createTestQueryClient } from "@sigo/state/testing";
import { TASK_SYNC_COLLECTIONS } from "@sigo/tasks/client";
import {
  DEFAULT_TASK_STATUSES,
  TASKS_COLLECTION,
  TASK_STATUSES_COLLECTION,
  type TaskRow,
  type TaskStatusRow,
} from "@sigo/tasks/contract";
import {
  PROJECTS_COLLECTION,
  type Workspace,
  type WorkspaceMember,
} from "@sigo/workspaces/contract";
import {
  openWorkspaceSyncSession,
  projectsCollectionDescriptor,
  type WorkspaceSyncSession,
} from "@sigo/workspaces/headless";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { WorkspaceTasksSyncProvider } from "../tasks/index.ts";
import { DocumentBacklinks } from "./document-backlinks.tsx";

const NOW = 1_765_700_000_000;
const SERVICE_ORIGIN = "https://api.sigo.sh";
const WORKSPACE: Workspace = {
  id: "ws-docs-backlinks",
  name: "Payments",
  key: "PAY",
  address: "pay",
  formerAddresses: [],
  color: "tile-1",
  role: "owner",
  memberCount: 1,
  membersCanInvite: true,
  canInvite: true,
  version: 1,
  createdAt: NOW,
  updatedAt: NOW,
};
const MEMBERS: readonly WorkspaceMember[] = [
  {
    accountId: "acc-leen",
    name: "Leen",
    role: "owner",
    joinedAt: NOW,
    via: "created",
    you: true,
  },
];

describe("DocumentBacklinks query key scoping and sessionSeq refetch", () => {
  afterEach(() => {
    cleanup();
  });

  it("scopes cache under queryKeys.service and refetches on sync ticks without leaking cache entries", async () => {
    const targetDoc = createWorkspaceDocumentListItem(
      { id: "01941234-5678-7abc-8def-000000000001", title: "Runbook" },
      NOW,
    );
    const sourceDoc = createWorkspaceDocumentListItem(
      { id: "01941234-5678-7abc-8def-000000000002", title: "Incident log" },
      NOW,
    );
    let backlinksResponse: DocumentBacklinkItem[] = [
      {
        sourceType: "document",
        sourceId: sourceDoc.id,
        title: sourceDoc.title,
        excerpt: "Initial excerpt",
        icon: null,
        shortId: sourceDoc.shortId,
        updatedAt: NOW,
      },
    ];
    let nextSeq = 2;
    const session: WorkspaceSyncSession = openWorkspaceSyncSession({
      workspaceId: WORKSPACE.id,
      serviceOrigin: SERVICE_ORIGIN,
      getToken: () => "token",
      collections: [
        ...TASK_SYNC_COLLECTIONS,
        projectsCollectionDescriptor,
        documentsCollectionDescriptor,
      ],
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
            [PROJECTS_COLLECTION]: [],
            [DOCUMENTS_COLLECTION]: [targetDoc, sourceDoc],
          },
        }),
        saveSnapshot: async () => undefined,
        saveDelta: async () => undefined,
        clear: async () => undefined,
      },
      outbox: {
        enqueue: async (input) => ({
          mutationId: input.mutationId,
          seq: nextSeq++,
          deduplicated: false,
          changes: [],
          result: {},
        }),
        pendingCount: () => 0,
      },
    });
    vi.spyOn(session, "query").mockImplementation(async () => backlinksResponse);
    await session.localReady;
    const queryClient = createTestQueryClient();

    try {
      render(
        <QueryClientProvider client={queryClient}>
          <WorkspaceTasksSyncProvider
            workspace={WORKSPACE}
            members={MEMBERS}
            sessionOverride={session}
            initialOffline={false}
          >
            <DocumentBacklinks documentId={targetDoc.id} />
          </WorkspaceTasksSyncProvider>
        </QueryClientProvider>,
      );

      await waitFor(() => {
        expect(screen.getByText("Initial excerpt")).toBeVisible();
      });

      const cachedKeys = queryClient
        .getQueryCache()
        .getAll()
        .map((entry) => entry.queryKey);
      expect(cachedKeys).toEqual([
        queryKeys.service(SERVICE_ORIGIN, "documents", "backlinks", WORKSPACE.id, targetDoc.id),
      ]);

      // Advance sync seq: backlinks refetch cleanly without multiplying cache entries.
      backlinksResponse = [
        {
          ...backlinksResponse[0]!,
          excerpt: "Updated excerpt after sync",
        },
      ];
      await act(async () => {
        await session.mutate({
          mutationId: "m-1",
          type: "documents.noop",
          payload: {},
        });
      });

      await waitFor(() => {
        expect(screen.getByText("Updated excerpt after sync")).toBeVisible();
      });
      expect(queryClient.getQueryCache().getAll()).toHaveLength(1);

      // Service sign-out cache eviction clears the backlinks entry completely.
      queryClient.removeQueries({ queryKey: queryKeys.service(SERVICE_ORIGIN) });
      expect(queryClient.getQueryCache().getAll()).toHaveLength(0);
    } finally {
      session.close();
    }
  });
  it("renders a Task backlink with its resolved status color", async () => {
    const targetDoc = createWorkspaceDocumentListItem(
      { id: "01941234-5678-7abc-8def-000000000011", title: "Runbook" },
      NOW,
    );
    const doing: TaskStatusRow = {
      ...DEFAULT_TASK_STATUSES[2]!,
      id: "status_doing",
      name: "Doing",
      nameKey: "doing",
      color: "label-teal",
      roles: ["work_started"],
    };
    const statuses: readonly TaskStatusRow[] = [
      ...DEFAULT_TASK_STATUSES.filter((status) => !status.roles.includes("work_started")),
      doing,
      {
        ...doing,
        id: "status_old_doing",
        name: "Old doing",
        nameKey: "old doing",
        color: "label-red",
        roles: [],
        mergedIntoId: "status_doing",
        deletedAt: NOW,
      },
    ];
    const task: TaskRow = {
      id: "task-1",
      number: 1,
      identifier: "PAY-1",
      title: "Fix Safari pay click",
      statusId: "status_old_doing",
      priority: "high",
      assignee: null,
      dueDate: null,
      descriptionMarkdown: "",
      descriptionSource: "client",
      projectId: null,
      outcomeId: null,
      parentTaskId: null,
      subTaskOrderKey: null,
      manualOrderKey: "aV",
      labelIds: [],
      createdBy: "acc-leen",
      createdAt: NOW,
      updatedAt: NOW,
      deletedAt: null,
      deletedBy: null,
    };
    const backlinksResponse: DocumentBacklinkItem[] = [
      {
        sourceType: "task",
        sourceId: task.id,
        title: task.title,
        taskKey: task.identifier!,
        taskNumber: task.number!,
        statusName: "Doing",
        statusCategory: "started",
        statusColor: "label-teal",
        excerpt: "See Runbook",
        updatedAt: NOW,
      },
    ];
    const session: WorkspaceSyncSession = openWorkspaceSyncSession({
      workspaceId: WORKSPACE.id,
      serviceOrigin: SERVICE_ORIGIN,
      getToken: () => "token",
      collections: [
        ...TASK_SYNC_COLLECTIONS,
        projectsCollectionDescriptor,
        documentsCollectionDescriptor,
      ],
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
            [TASK_STATUSES_COLLECTION]: statuses,
            [TASKS_COLLECTION]: [task],
            [PROJECTS_COLLECTION]: [],
            [DOCUMENTS_COLLECTION]: [targetDoc],
          },
        }),
        saveSnapshot: async () => undefined,
        saveDelta: async () => undefined,
        clear: async () => undefined,
      },
      outbox: {
        enqueue: async (input) => ({
          mutationId: input.mutationId,
          seq: 2,
          deduplicated: false,
          changes: [],
          result: {},
        }),
        pendingCount: () => 0,
      },
    });
    vi.spyOn(session, "query").mockImplementation(async () => backlinksResponse);
    await session.localReady;
    const queryClient = createTestQueryClient();
    try {
      const { container } = render(
        <QueryClientProvider client={queryClient}>
          <WorkspaceTasksSyncProvider
            workspace={WORKSPACE}
            members={MEMBERS}
            sessionOverride={session}
            initialOffline={false}
          >
            <DocumentBacklinks documentId={targetDoc.id} />
          </WorkspaceTasksSyncProvider>
        </QueryClientProvider>,
      );
      await waitFor(() => {
        expect(screen.getByText("PAY-1 Fix Safari pay click")).toBeVisible();
      });
      const glyph = container.querySelector(
        '[data-slot="document-backlink-item"][data-source-type="task"] [data-slot="task-status-glyph"]',
      );
      expect(glyph).toHaveAttribute("data-category", "started");
      expect(glyph).toHaveStyle({ color: "var(--label-teal)" });
    } finally {
      session.close();
    }
  });
});
