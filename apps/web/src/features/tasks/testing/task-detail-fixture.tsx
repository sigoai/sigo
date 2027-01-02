import { createTestQueryClient } from "@sigo/state/testing";
import { TASK_SYNC_COLLECTIONS, tasksCollectionDescriptor } from "@sigo/tasks/client";
import {
  DEFAULT_TASK_STATUSES,
  TASKS_COLLECTION,
  TASK_STATUSES_COLLECTION,
  type TaskEvent,
  type TaskRow,
  type TaskStatusRow,
} from "@sigo/tasks/contract";
import type { Workspace, WorkspaceMember, WorkspaceRole } from "@sigo/workspaces/contract";
import { openWorkspaceSyncSession, type WorkspaceSyncSession } from "@sigo/workspaces/headless";
import { QueryClientProvider } from "@tanstack/react-query";
import { render } from "@testing-library/react";
import { vi } from "vitest";

import { TaskDetailView, type TaskDetailViewProps } from "../task-detail-view.tsx";
import { WorkspaceTasksSyncProvider } from "../workspace-tasks-sync-context.tsx";

export const NOW = Date.UTC(2026, 11, 10, 12, 0, 0);

export const WORKSPACE: Workspace = {
  id: "ws-pay",
  name: "Payments",
  address: "payments",
  formerAddresses: [],
  key: "PAY",
  color: "tile-1",
  role: "owner",
  memberCount: 3,
  membersCanInvite: true,
  canInvite: true,
  version: 1,
  createdAt: NOW - 10 * 86_400_000,
  updatedAt: NOW - 86_400_000,
};

export const MEMBERS: readonly WorkspaceMember[] = [
  {
    accountId: "acc-zio",
    name: "Zio",
    role: "owner",
    joinedAt: NOW - 10 * 86_400_000,
    via: "created",
    you: true,
  },
  {
    accountId: "acc-mei",
    name: "Mei",
    role: "member",
    joinedAt: NOW - 5 * 86_400_000,
    via: "invitation",
    you: false,
  },
  {
    accountId: "acc-sam",
    name: "Sam Guest",
    role: "guest",
    joinedAt: NOW - 3 * 86_400_000,
    via: "link",
    you: false,
  },
];

export function makeTask(
  overrides: Partial<TaskRow> & { readonly id: string; readonly title: string },
): TaskRow {
  return {
    number: 41,
    identifier: "PAY-41",
    statusId: "status_planned",
    priority: "high",
    assignee: { kind: "member", accountId: "acc-mei" },
    dueDate: "2026-12-12",
    descriptionMarkdown:
      "The pay button does not respond in **Safari 17**.\n\n- [x] Reproduce in Safari 17\n- [ ] VoiceOver reads the button label",
    descriptionSource: "markdown",
    projectId: null,
    outcomeId: null,
    parentTaskId: null,
    subTaskOrderKey: null,
    manualOrderKey: "aV",
    labelIds: [],
    createdBy: "acc-mei",
    createdAt: Date.UTC(2026, 11, 4, 10, 0, 0),
    updatedAt: NOW - 9 * 60_000,
    deletedAt: null,
    deletedBy: null,
    ...overrides,
  };
}

/** Every role has a status of this Workspace, and one status is deleted. */
export function roleReplacedStatuses(): readonly TaskStatusRow[] {
  const statuses: TaskStatusRow[] = DEFAULT_TASK_STATUSES.map((status) => {
    if (status.roles.includes("new_task")) {
      return { ...status, id: "status_todo", name: "Todo", nameKey: "todo", color: "label-teal" };
    }
    if (status.roles.includes("work_started")) {
      return {
        ...status,
        id: "status_doing",
        name: "Doing",
        nameKey: "doing",
        color: "label-violet",
      };
    }
    if (status.roles.includes("accepted")) {
      return { ...status, id: "status_shipped", name: "Done", nameKey: "done" };
    }
    if (status.roles.includes("canceled")) {
      return {
        ...status,
        id: "status_stopped",
        name: "Stopped",
        nameKey: "stopped",
        color: "label-red",
      };
    }
    if (status.roles.includes("duplicate")) {
      return {
        ...status,
        id: "status_same_work",
        name: "Same work",
        nameKey: "same work",
        color: "label-orange",
      };
    }
    return status;
  });
  return [
    ...statuses,
    {
      ...statuses[0]!,
      id: "status_archived_stage",
      name: "Archived stage",
      nameKey: "archived stage",
      category: "started",
      position: 8,
      color: "label-orange",
      roles: [],
      mergedIntoId: "status_shipped",
      deletedAt: NOW,
    },
  ];
}

export async function createSeededSession(options: {
  readonly tasks: readonly TaskRow[];
  readonly role?: WorkspaceRole;
  readonly statuses?: readonly TaskStatusRow[];
}): Promise<WorkspaceSyncSession> {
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
        seq: 5,
        workspaceKey: WORKSPACE.key,
        role: options.role ?? "owner",
        collections: {
          [TASK_STATUSES_COLLECTION]: options.statuses ?? DEFAULT_TASK_STATUSES,
          [TASKS_COLLECTION]: options.tasks,
        },
      }),
      saveSnapshot: async () => undefined,
      saveDelta: async () => undefined,
      clear: async () => undefined,
    },
    outbox: {
      enqueue: async (input) => {
        const rawPayload =
          input.payload && typeof input.payload === "object"
            ? (input.payload as Record<string, unknown>)
            : {};
        const taskId = typeof rawPayload["id"] === "string" ? rawPayload["id"] : "t-41";
        if (input.type === "tasks.delete") {
          return {
            mutationId: input.mutationId,
            seq: 6,
            deduplicated: false,
            changes: [
              {
                seq: 6,
                collection: TASKS_COLLECTION,
                entityId: taskId,
                op: "delete",
                payload: null,
                actorAccountId: "acc-zio",
                createdAt: NOW,
              },
            ],
            result: {
              deleted: true,
              deletedAt: NOW,
              restoreDeadline: NOW + 30 * 86_400_000,
            },
          };
        }
        const existing =
          session.getCollection(tasksCollectionDescriptor).get(taskId) ??
          options.tasks.find((task) => task.id === taskId) ??
          makeTask({ id: taskId, title: "Updated" });
        return {
          mutationId: input.mutationId,
          seq: 6,
          deduplicated: false,
          changes: [
            {
              seq: 6,
              collection: TASKS_COLLECTION,
              entityId: taskId,
              op: "upsert",
              payload: existing,
              actorAccountId: "acc-zio",
              createdAt: NOW,
            },
          ],
          result: {
            task: existing,
          },
        };
      },
      pendingCount: () => 0,
    },
  });
  await session.localReady;
  return session;
}

export function renderDetail(options: {
  readonly session: WorkspaceSyncSession;
  readonly task: TaskRow;
  readonly role?: WorkspaceRole;
  readonly members?: readonly WorkspaceMember[];
  readonly onCloseTask?: () => void;
  readonly onStepToTask?: (taskKey: string) => void;
  readonly eventsOverride?: readonly TaskEvent[];
  readonly forceNarrow?: boolean;
  readonly renderDescription?: TaskDetailViewProps["renderDescription"];
  readonly renderHistoryPanel?: TaskDetailViewProps["renderHistoryPanel"];
}) {
  const queryClient = createTestQueryClient();
  const workspace: Workspace = {
    ...WORKSPACE,
    role: options.role ?? "owner",
    canInvite: (options.role ?? "owner") !== "guest",
  };
  return render(
    <QueryClientProvider client={queryClient}>
      <WorkspaceTasksSyncProvider
        workspace={workspace}
        members={options.members ?? MEMBERS}
        currentAccountId="acc-zio"
        sessionOverride={options.session}
      >
        <TaskDetailView
          task={options.task}
          onOpenTask={vi.fn()}
          onCloseTask={options.onCloseTask ?? vi.fn()}
          onStepToTask={options.onStepToTask}
          now={NOW}
          {...(options.eventsOverride !== undefined && { eventsOverride: options.eventsOverride })}
          {...(options.forceNarrow !== undefined && { forceNarrow: options.forceNarrow })}
          {...(options.renderDescription !== undefined && {
            renderDescription: options.renderDescription,
          })}
          {...(options.renderHistoryPanel !== undefined && {
            renderHistoryPanel: options.renderHistoryPanel,
          })}
        />
      </WorkspaceTasksSyncProvider>
    </QueryClientProvider>,
  );
}
