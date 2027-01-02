import {
  type SubjectUpdate,
  type UpdateNews,
  COMMENT_UPDATES_COLLECTION,
  COMMENT_FOLLOWERS_COLLECTION,
  subjectUpdateSchema,
  followerId,
  subjectKey,
  COMMENTS_COLLECTION,
  COMMENT_REACTIONS_COLLECTION,
  COMMENT_THREADS_COLLECTION,
  type CommentRow,
  type CommentReaction,
  type CommentThread,
} from "@sigo/comments/contract";
import { TASK_SYNC_COLLECTIONS, tasksCollectionDescriptor } from "@sigo/tasks/client";
import {
  DEFAULT_TASK_STATUSES,
  TASKS_COLLECTION,
  TASK_STATUSES_COLLECTION,
  TASK_COMPLETIONS_COLLECTION,
  TASK_LABELS_COLLECTION,
  TASK_LABEL_GROUPS_COLLECTION,
  TASK_VIEWS_COLLECTION,
  TASK_DELIVERIES_COLLECTION,
  type TaskDeliveryRow,
  type TaskLabelRow,
  type TaskRow,
  type TaskStatusRow,
  type TaskViewRow,
} from "@sigo/tasks/contract";
import type { Workspace, WorkspaceMember, WorkspaceRole } from "@sigo/workspaces/contract";
import {
  openWorkspaceSyncSession,
  type OpenWorkspaceSyncSessionOptions,
  type WorkspaceMutationRejection,
  type WorkspaceSyncSession,
} from "@sigo/workspaces/headless";
import { render } from "@testing-library/react";
import { vi } from "vitest";

import type { DesktopHost } from "../desktop-host/desktop-host.ts";
import { DesktopHostContext } from "../desktop-host/use-desktop-host.ts";
import { TASK_COMMENT_TEXT_MUTATIONS } from "./refused-task-comments.ts";
import { TaskListView } from "./task-list-view.tsx";
import type { TaskViewLink } from "./use-task-view.ts";
import { WorkspaceOfflineStatus } from "./workspace-sync-status.tsx";
import { WorkspaceNewTaskButton } from "./workspace-task-bar-controls.tsx";
import { WorkspaceTasksSyncProvider } from "./workspace-tasks-sync-context.tsx";

export const NOW = Date.UTC(2026, 11, 10, 12, 0, 0);

export const WORKSPACE: Workspace = {
  id: "ws-pay",
  name: "Payments",
  key: "PAY",
  address: "pay",
  formerAddresses: [],
  color: "tile-1",
  role: "owner",
  memberCount: 3,
  membersCanInvite: true,
  canInvite: true,
  version: 1,
  createdAt: NOW - 86_400_000,
  updatedAt: NOW - 86_400_000,
};

export const MEMBERS: readonly WorkspaceMember[] = [
  {
    accountId: "acc-zio",
    name: "Zio",
    role: "owner",
    joinedAt: NOW - 86_400_000,
    via: "created",
    you: true,
  },
  {
    accountId: "acc-mei",
    name: "Mei",
    role: "member",
    joinedAt: NOW - 50_000,
    via: "invitation",
    you: false,
  },
  {
    accountId: "acc-sam",
    name: "Sam Guest",
    role: "guest",
    joinedAt: NOW - 40_000,
    via: "link",
    you: false,
  },
];

export function makeLabel(id: string, name: string, description = ""): TaskLabelRow {
  return {
    id,
    name,
    nameKey: name.toLowerCase(),
    description,
    color: "label-gray",
    groupId: null,
    mergedIntoId: null,
    archivedAt: null,
    deletedAt: null,
    createdBy: "acc-zio",
    updatedBy: "acc-zio",
    createdAt: NOW,
    updatedAt: NOW,
  };
}

export function makeStatus(
  overrides: Partial<TaskStatusRow> & {
    readonly id: string;
    readonly name: string;
    readonly category: TaskStatusRow["category"];
    readonly position: number;
  },
): TaskStatusRow {
  return {
    nameKey: overrides.name.toLowerCase(),
    description: "",
    color: "label-gray",
    roles: [],
    mergedIntoId: null,
    deletedAt: null,
    createdBy: "acc-zio",
    updatedBy: "acc-zio",
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

export function makeTask(
  overrides: Partial<TaskRow> & { readonly id: string; readonly title: string },
): TaskRow {
  return {
    number: 1,
    identifier: "PAY-1",
    statusId: "status_planned",
    priority: "none",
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
    createdBy: "acc-zio",
    createdAt: NOW - 3_600_000,
    updatedAt: NOW - 600_000,
    deletedAt: null,
    deletedBy: null,
    ...overrides,
  };
}

/** A comment by Mei that opens a thread. Give it a `threadId` to make it a reply. */
export function makeComment(
  overrides: Partial<CommentRow> & { readonly id: string; readonly body: string },
): CommentRow {
  return {
    subject: { kind: "task", id: "t-1" },
    threadId: overrides.id,
    authorId: "acc-mei",
    authorName: "Mei",
    via: null,
    createdAt: NOW - 3_600_000,
    editedAt: null,
    deletedAt: null,
    ...overrides,
  };
}

/** A new comment by Mei on a Task. */
export function makeUpdate(
  overrides: Omit<Partial<SubjectUpdate>, "news"> & {
    readonly id: string;
    readonly news?: Partial<UpdateNews>;
  },
): SubjectUpdate {
  const { news, ...update } = overrides;
  const subject = { kind: "task", id: update.id } as const;
  return subjectUpdateSchema.parse({
    waiting: null,
    at: NOW - 12 * 60_000,
    firstCommentId: null,
    through: 1,
    ...update,
    id: subjectKey(subject),
    subject,
    news: {
      kind: "comment",
      actorId: "acc-mei",
      actorName: "Mei",
      via: null,
      commentId: "c-1",
      excerpt: "Why now?",
      ...news,
    },
  });
}

export async function createSeededSession(options: {
  readonly tasks: readonly TaskRow[];
  /** Said about the first Task. */
  readonly comments?: readonly CommentRow[];
  /** How threads were resolved, by their id. The others are open. */
  readonly resolutions?: Readonly<Record<string, CommentThread["resolution"]>>;
  readonly reactions?: readonly CommentReaction[];
  /** Account ids of who follows the first Task. */
  readonly followers?: readonly string[];
  /** What was delivered on the first Task. */
  readonly deliveries?: readonly TaskDeliveryRow[];
  readonly labels?: readonly TaskLabelRow[];
  readonly statuses?: readonly TaskStatusRow[];
  readonly views?: readonly TaskViewRow[];
  /** What is new for the person who looks. */
  readonly updates?: readonly SubjectUpdate[];
  readonly role?: WorkspaceRole;
  readonly connectWebSocket?: OpenWorkspaceSyncSessionOptions["connectWebSocket"];
}): Promise<{
  readonly session: WorkspaceSyncSession;
  readonly emitRejection: (rejection: WorkspaceMutationRejection) => void;
}> {
  const rejectionListeners = new Set<(rejection: WorkspaceMutationRejection) => void>();
  const session = openWorkspaceSyncSession({
    workspaceId: WORKSPACE.id,
    serviceOrigin: "https://api.sigo.sh",
    getToken: () => "test-token",
    collections: TASK_SYNC_COLLECTIONS,
    // As a page that opens on a Task does it.
    startAt: () => options.tasks[0]?.id,
    indexedDB: null,
    broadcastChannel: null,
    autoReconnect: false,
    fetch: async () => Response.json({ version: 1, phase: "open", recoveryGeneration: 1 }),
    connectWebSocket: options.connectWebSocket ?? (() => new Promise(() => undefined)),
    storage: {
      loadInitialState: async () => ({
        seq: 5,
        workspaceKey: WORKSPACE.key,
        role: options.role ?? "owner",
        collections: {
          [TASK_STATUSES_COLLECTION]: options.statuses ?? DEFAULT_TASK_STATUSES,
          [TASKS_COLLECTION]: options.tasks,
          [TASK_COMPLETIONS_COLLECTION]: [],
          [TASK_LABELS_COLLECTION]: options.labels ?? [],
          [TASK_LABEL_GROUPS_COLLECTION]: [],
          [TASK_DELIVERIES_COLLECTION]: options.deliveries ?? [],
          [TASK_VIEWS_COLLECTION]: options.views ?? [],
          [COMMENT_UPDATES_COLLECTION]: options.updates ?? [],
          [COMMENT_THREADS_COLLECTION]: (options.comments ?? [])
            .filter(({ id, threadId }) => id === threadId)
            .map(({ id }) => ({
              id,
              subject: { kind: "task", id: options.tasks[0]?.id },
              resolution: options.resolutions?.[id] ?? null,
            })),
          [COMMENT_REACTIONS_COLLECTION]: options.reactions ?? [],
          [COMMENTS_COLLECTION]: (options.comments ?? []).map((comment) =>
            Object.assign(comment, { subject: { kind: "task", id: options.tasks[0]?.id } }),
          ),
          [COMMENT_FOLLOWERS_COLLECTION]: (options.followers ?? []).map((accountId) => {
            const taskId = options.tasks[0]?.id ?? "";
            const subject = { kind: "task", id: taskId } as const;
            return { id: followerId(subject, accountId), subject, accountId };
          }),
        },
      }),
      saveSnapshot: async () => undefined,
      saveDelta: async () => undefined,
      clear: async () => undefined,
    },
    outbox: {
      enqueue: async (input) => {
        // These stay pending, which keeps showing them as the person made them.
        if (/^taskViews\.|^comments\.|setFollowing|UpdatesRead|decideDelivery/.test(input.type))
          return new Promise(() => undefined);
        const rawPayload =
          input.payload && typeof input.payload === "object"
            ? (input.payload as Record<string, unknown>)
            : {};
        const taskId = typeof rawPayload["id"] === "string" ? rawPayload["id"] : "t-1";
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
        const original = options.tasks.find(({ id }) => id === taskId);
        const labelChanges =
          input.type === "tasks.update" && rawPayload["labelOperationId"] && original
            ? {
                added: existing.labelIds.filter((id) => !original.labelIds.includes(id)),
                removed: original.labelIds.filter((id) => !existing.labelIds.includes(id)),
              }
            : undefined;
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
            ...(labelChanges && { labelChanges }),
          },
        };
      },
      pendingCount: () => 0,
    },
  });
  await session.localReady;

  const originalOnRejected = session.onMutationRejected.bind(session);
  // What the outbox keeps of a refused comment until its text is back in the field.
  const kept = new Map<string, WorkspaceMutationRejection>();
  const patchedSession: WorkspaceSyncSession = {
    ...session,
    listArchivedMutations: async () => [...kept.values()],
    discardArchivedMutation: async (mutationId) => void kept.delete(mutationId),
    onMutationRejected: (listener) => {
      rejectionListeners.add(listener);
      const unsub = originalOnRejected(listener);
      return () => {
        rejectionListeners.delete(listener);
        unsub();
      };
    },
  };

  return {
    session: patchedSession,
    emitRejection: (rejection) => {
      if (TASK_COMMENT_TEXT_MUTATIONS.has(rejection.type))
        kept.set(rejection.mutationId, rejection);
      for (const listener of rejectionListeners) listener(rejection);
    },
  };
}

export function renderList(options: {
  readonly session: WorkspaceSyncSession;
  readonly fixedProjectId?: string;
  readonly role?: WorkspaceRole;
  readonly onOpenTask?: (task: TaskRow) => void;
  readonly initialFirstLoad?: boolean;
  readonly initialProgress?: { loaded: number; total: number } | null;
  readonly initialOffline?: boolean;
  readonly initialPendingCount?: number;
  /** Desktop around the page; a browser without it. */
  readonly desktopHost?: DesktopHost;
  /** What the address asks for. */
  readonly viewLink?: TaskViewLink;
}) {
  const workspace: Workspace = {
    ...WORKSPACE,
    role: options.role ?? "owner",
    canInvite: (options.role ?? "owner") !== "guest",
  };
  return render(
    <DesktopHostContext value={options.desktopHost}>
      <WorkspaceTasksSyncProvider
        workspace={workspace}
        members={MEMBERS}
        currentAccountId="acc-zio"
        sessionOverride={options.session}
        viewLink={options.viewLink}
        {...(options.initialFirstLoad !== undefined && {
          initialFirstLoad: options.initialFirstLoad,
        })}
        {...(options.initialProgress !== undefined && { initialProgress: options.initialProgress })}
        {...(options.initialOffline !== undefined && { initialOffline: options.initialOffline })}
        {...(options.initialPendingCount !== undefined && {
          initialPendingCount: options.initialPendingCount,
        })}
      >
        <WorkspaceOfflineStatus />
        <WorkspaceNewTaskButton />
        <TaskListView
          onOpenTask={options.onOpenTask ?? vi.fn()}
          now={NOW}
          fixedProjectId={options.fixedProjectId}
        />
      </WorkspaceTasksSyncProvider>
    </DesktopHostContext>,
  );
}
