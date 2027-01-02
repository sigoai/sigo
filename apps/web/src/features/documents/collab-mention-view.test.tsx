import { documentsCollectionDescriptor } from "@sigo/documents/client";
import { DOCUMENTS_COLLECTION } from "@sigo/documents/contract";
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
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { NodeViewProps } from "@tiptap/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { WorkspaceTasksSyncProvider } from "../tasks/index.ts";
import { CollabMentionNavigationProvider } from "./collab-mention-context.tsx";
import { MentionChipNodeView } from "./collab-mention-view.tsx";

const NOW = 1_765_700_000_000;
const WORKSPACE: Workspace = {
  id: "ws-mentions",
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
  {
    accountId: "acc-mei",
    name: "Mei",
    role: "member",
    joinedAt: NOW,
    via: "invitation",
    you: false,
  },
];

function makeMentionNodeViewProps(attrs: {
  readonly kind: string;
  readonly targetId: string;
  readonly label: string;
}): NodeViewProps {
  return {
    node: { attrs },
  } as unknown as NodeViewProps;
}

describe("MentionChipNodeView member navigation (SIGO-787 US #45)", () => {
  afterEach(() => {
    cleanup();
  });

  it("shows a noninteractive private Explainer when there is no authorized Workspace context", () => {
    render(
      <MentionChipNodeView
        {...makeMentionNodeViewProps({
          kind: "explainer",
          targetId: "01941234-5678-7abc-8def-0123456789ab",
          label: "Unreleased topology diagram",
        })}
      />,
    );
    expect(screen.getByText("Private Explainer")).toBeVisible();
    expect(screen.queryByText("Unreleased topology diagram")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("renders active member chips as clickable buttons calling openMember, and former members as non-clickable spans", async () => {
    const session: WorkspaceSyncSession = openWorkspaceSyncSession({
      workspaceId: WORKSPACE.id,
      serviceOrigin: "https://api.sigo.sh",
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
            [DOCUMENTS_COLLECTION]: [],
          },
        }),
        saveSnapshot: async () => undefined,
        saveDelta: async () => undefined,
        clear: async () => undefined,
      },
    });
    await session.localReady;
    const queryClient = createTestQueryClient();
    const openMember = vi.fn();
    const navigation = {
      openMember,
      openTask: vi.fn(),
      openDocument: vi.fn(),
      openProject: vi.fn(),
    };

    try {
      render(
        <QueryClientProvider client={queryClient}>
          <WorkspaceTasksSyncProvider
            workspace={WORKSPACE}
            members={MEMBERS}
            sessionOverride={session}
            initialOffline={false}
          >
            <CollabMentionNavigationProvider navigation={navigation}>
              <MentionChipNodeView
                {...makeMentionNodeViewProps({
                  kind: "member",
                  targetId: "acc-mei",
                  label: "Mei",
                })}
              />
              <MentionChipNodeView
                {...makeMentionNodeViewProps({
                  kind: "member",
                  targetId: "acc-former",
                  label: "Alex",
                })}
              />
            </CollabMentionNavigationProvider>
          </WorkspaceTasksSyncProvider>
        </QueryClientProvider>,
      );

      const meiButton = screen.getByRole("button", { name: "@Mei" });
      expect(meiButton).toBeVisible();
      fireEvent.click(meiButton);
      expect(openMember).toHaveBeenCalledWith("acc-mei");

      // Former member chip is non-clickable (not a button) and marked deleted.
      expect(screen.queryByRole("button", { name: "@Alex" })).toBeNull();
      const formerChip = screen.getByText("@Alex").closest('[data-slot="collab-mention-chip"]');
      expect(formerChip).toHaveAttribute("data-deleted", "true");
    } finally {
      session.close();
    }
  });
  it("resolves merged Task status mentions to the live status and renders its color", async () => {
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
      id: "task-41",
      number: 41,
      identifier: "PAY-41",
      title: "Safari pay button",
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
    const session: WorkspaceSyncSession = openWorkspaceSyncSession({
      workspaceId: WORKSPACE.id,
      serviceOrigin: "https://api.sigo.sh",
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
            [DOCUMENTS_COLLECTION]: [],
          },
        }),
        saveSnapshot: async () => undefined,
        saveDelta: async () => undefined,
        clear: async () => undefined,
      },
    });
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
            <MentionChipNodeView
              {...makeMentionNodeViewProps({
                kind: "task",
                targetId: task.id,
                label: "PAY-41 Old label",
              })}
            />
          </WorkspaceTasksSyncProvider>
        </QueryClientProvider>,
      );
      const chip = screen.getByText("PAY-41 Safari pay button").closest("button");
      expect(chip).not.toBeNull();
      expect(chip).toHaveTextContent("Doing");
      const glyph = chip?.querySelector('[data-slot="task-status-glyph"]');
      expect(glyph).toHaveAttribute("data-category", "started");
      expect(glyph).toHaveStyle({ color: "var(--label-teal)" });
    } finally {
      session.close();
    }
  });
});
