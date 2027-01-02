import { createTestQueryClient } from "@sigo/state/testing";
import { TASK_SYNC_COLLECTIONS, tasksCollectionDescriptor } from "@sigo/tasks/client";
import {
  DEFAULT_TASK_STATUSES,
  TASKS_COLLECTION,
  TASK_STATUSES_COLLECTION,
  type DeletedTaskInfo,
  type ResolvedTask,
  type TaskRow,
} from "@sigo/tasks/contract";
import type { Workspace, WorkspaceMember } from "@sigo/workspaces/contract";
import { openWorkspaceSyncSession, type WorkspaceSyncSession } from "@sigo/workspaces/headless";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { clearAllTaskCommentDrafts, taskCommentDrafts } from "./task-comment-drafts.ts";
import { WorkspaceTasksCardContent } from "./workspace-task-bar-controls.tsx";
import { WorkspaceTasksSyncProvider } from "./workspace-tasks-sync-context.tsx";

const NOW = Date.UTC(2026, 11, 10, 12, 0, 0);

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
];

function makeTask(
  overrides: Partial<TaskRow> & { readonly id: string; readonly title: string },
): TaskRow {
  return {
    number: 41,
    identifier: "PAY-41",
    statusId: "status_planned",
    priority: "high",
    assignee: { kind: "member", accountId: "acc-mei" },
    dueDate: null,
    descriptionMarkdown: "",
    descriptionSource: "client",
    projectId: null,
    outcomeId: null,
    parentTaskId: null,
    subTaskOrderKey: null,
    manualOrderKey: "aV",
    labelIds: [],
    createdBy: "acc-mei",
    createdAt: NOW - 86_400_000,
    updatedAt: NOW - 60_000,
    deletedAt: null,
    deletedBy: null,
    ...overrides,
  };
}

async function createSession(options: {
  readonly tasks: readonly TaskRow[];
  readonly deletedInfo?: DeletedTaskInfo;
  readonly restoredTask?: TaskRow;
}): Promise<WorkspaceSyncSession> {
  const session = openWorkspaceSyncSession({
    workspaceId: WORKSPACE.id,
    serviceOrigin: "https://api.sigo.sh",
    getToken: () => "tok",
    collections: TASK_SYNC_COLLECTIONS,
    indexedDB: null,
    broadcastChannel: null,
    autoReconnect: false,
    connectWebSocket: () => new Promise(() => undefined),
    storage: {
      loadInitialState: async () => ({
        seq: 5,
        workspaceKey: WORKSPACE.key,
        role: "owner",
        collections: {
          [TASK_STATUSES_COLLECTION]: DEFAULT_TASK_STATUSES,
          [TASKS_COLLECTION]: options.tasks,
        },
      }),
      saveSnapshot: async () => undefined,
      saveDelta: async () => undefined,
      clear: async () => undefined,
    },
    outbox: {
      enqueue: async (input) => {
        if (input.type === "tasks.restore" && options.restoredTask) {
          return {
            mutationId: input.mutationId,
            seq: 6,
            deduplicated: false,
            changes: [
              {
                seq: 6,
                collection: TASKS_COLLECTION,
                entityId: options.restoredTask.id,
                op: "upsert",
                payload: options.restoredTask,
                actorAccountId: "acc-zio",
                createdAt: NOW,
              },
            ],
            result: { task: options.restoredTask },
          };
        }
        if (input.type === "tasks.delete") {
          return {
            mutationId: input.mutationId,
            seq: 6,
            deduplicated: false,
            changes: [
              {
                seq: 6,
                collection: TASKS_COLLECTION,
                entityId: "t-41",
                op: "delete",
                payload: null,
                actorAccountId: "acc-mei",
                createdAt: NOW,
              },
            ],
            result: {},
          };
        }
        const existing =
          session.getCollection(tasksCollectionDescriptor).list()[0] ??
          makeTask({ id: "t-41", title: "Restored" });
        return {
          mutationId: input.mutationId,
          seq: 6,
          deduplicated: false,
          changes: [],
          result: { task: existing },
        };
      },
      pendingCount: () => 0,
    },
  });
  await session.localReady;

  return {
    ...session,
    getStatus: () => "synced",
    query: async (input) => {
      if (input.type === "tasks.getDeletedInfo" && options.deletedInfo) {
        return { deletedInfo: options.deletedInfo };
      }
      if (input.type === "tasks.listEvents") {
        return { events: [] };
      }
      throw new Error("NOT_FOUND");
    },
  };
}

describe("WorkspaceTasksCardContent link resolution", () => {
  const sessions: WorkspaceSyncSession[] = [];

  afterEach(() => {
    cleanup();
    clearAllTaskCommentDrafts("https://api.sigo.sh");
    for (const s of sessions) s.close();
    sessions.length = 0;
  });

  it("canonicalizes a former Workspace key link (OLD-41 -> PAY-41) via resolveTaskIdentifier", async () => {
    const task = makeTask({ id: "t-41", number: 41, identifier: "PAY-41", title: "Safari fix" });
    const session = await createSession({ tasks: [task] });
    sessions.push(session);
    const onCanonicalizeTask = vi.fn();
    const resolveMock = vi.fn<(id: string, wsId?: string) => Promise<ResolvedTask | null>>(
      async () => ({
        workspaceId: "ws-pay",
        workspaceKey: "PAY",
        taskId: "t-41",
        number: 41,
        identifier: "PAY-41",
        status: "active",
        task,
        deletedInfo: null,
      }),
    );

    render(
      <QueryClientProvider client={createTestQueryClient()}>
        <WorkspaceTasksSyncProvider
          workspace={WORKSPACE}
          members={MEMBERS}
          currentAccountId="acc-zio"
          sessionOverride={session}
          resolveTaskIdentifierOverride={resolveMock}
        >
          <WorkspaceTasksCardContent
            selectedTaskKey="OLD-41"
            onOpenTask={vi.fn()}
            onCloseTask={vi.fn()}
            onCanonicalizeTask={onCanonicalizeTask}
          />
        </WorkspaceTasksSyncProvider>
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(onCanonicalizeTask).toHaveBeenCalledWith("ws-pay", "PAY-41");
    });
  });

  it("asks the Service about a missing Task once, when every Task has arrived", async () => {
    const seeded = await createSession({ tasks: [] });
    sessions.push(seeded);
    let status: ReturnType<WorkspaceSyncSession["getStatus"]> = "connecting";
    const listeners = new Set<() => void>();
    const query = vi.fn(async () => {
      throw new Error("NOT_FOUND");
    });
    const session: WorkspaceSyncSession = {
      ...seeded,
      query,
      getStatus: () => status,
      subscribe: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    };
    render(
      <QueryClientProvider client={createTestQueryClient()}>
        <WorkspaceTasksSyncProvider
          workspace={WORKSPACE}
          members={MEMBERS}
          currentAccountId="acc-zio"
          sessionOverride={session}
          resolveTaskIdentifierOverride={async () => null}
        >
          <WorkspaceTasksCardContent
            selectedTaskKey="PAY-41"
            onOpenTask={vi.fn()}
            onCloseTask={vi.fn()}
          />
        </WorkspaceTasksSyncProvider>
      </QueryClientProvider>,
    );
    await act(async () => undefined);
    expect(query).not.toHaveBeenCalled();
    expect(screen.queryByRole("heading", { name: "Task not found" })).toBeNull();

    act(() => {
      status = "synced";
      for (const listener of listeners) listener();
    });
    expect(await screen.findByRole("heading", { name: "Task not found" })).toBeVisible();
    expect(query).toHaveBeenCalledTimes(1);
  });

  it("renders Deleted Task page when opening a deleted Task link and restores with the same number", async () => {
    const restoredTask = makeTask({
      id: "t-41",
      number: 41,
      identifier: "PAY-41",
      title: "Fix Safari pay click",
    });
    const deletedInfo: DeletedTaskInfo = {
      taskId: "t-41",
      number: 41,
      identifier: "PAY-41",
      title: "Fix Safari pay click",
      deletedBy: "acc-mei",
      deletedByName: "Mei",
      deletedAt: Date.UTC(2026, 11, 10, 10, 0, 0),
      restoreDeadline: Date.UTC(2027, 0, 9, 10, 0, 0),
      canRestore: true,
    };
    const session = await createSession({
      tasks: [],
      deletedInfo,
      restoredTask,
    });
    sessions.push(session);
    const user = userEvent.setup();

    render(
      <QueryClientProvider client={createTestQueryClient()}>
        <WorkspaceTasksSyncProvider
          workspace={WORKSPACE}
          members={MEMBERS}
          currentAccountId="acc-zio"
          sessionOverride={session}
        >
          <WorkspaceTasksCardContent
            selectedTaskKey="PAY-41"
            onOpenTask={vi.fn()}
            onCloseTask={vi.fn()}
            onCanonicalizeTask={vi.fn()}
          />
        </WorkspaceTasksSyncProvider>
      </QueryClientProvider>,
    );

    expect(
      await screen.findByRole("heading", { level: 1, name: "PAY-41 was deleted" }),
    ).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Restore" }));

    expect(
      await screen.findByRole("heading", { level: 1, name: "Fix Safari pay click" }),
    ).toBeVisible();
    expect(screen.getByRole("navigation", { name: "Breadcrumb" })).toHaveTextContent("PAY-41");
  });

  it("keeps the unsent texts of a Task that is deleted, with or without a connection", async () => {
    const task = makeTask({ id: "t-41", title: "Fix Safari pay click" });
    const deletedInfo: DeletedTaskInfo = {
      taskId: "t-41",
      number: 41,
      identifier: "PAY-41",
      title: "Fix Safari pay click",
      deletedBy: "acc-mei",
      deletedByName: "Mei",
      deletedAt: NOW,
      restoreDeadline: NOW + 30 * 86_400_000,
      canRestore: false,
    };
    const drafts = taskCommentDrafts({
      serviceOrigin: "https://api.sigo.sh",
      workspaceId: "ws-pay",
      accountId: "acc-zio",
    });
    drafts.write("task:t-41", "t-41", "I will test it **on an iPad**.");
    drafts.write("thread:c-1", "t-41", "Half a reply");
    drafts.write("task:t-42", "t-42", "About another Task");
    const user = userEvent.setup();

    for (const [info, heading] of [
      [deletedInfo, "PAY-41 was deleted"],
      [undefined, "Task not found"],
    ] as const) {
      const session = await createSession({ tasks: [task], ...(info && { deletedInfo: info }) });
      sessions.push(session);
      const onCloseTask = vi.fn();
      const { unmount } = render(
        <QueryClientProvider client={createTestQueryClient()}>
          <WorkspaceTasksSyncProvider
            workspace={WORKSPACE}
            members={MEMBERS}
            currentAccountId="acc-zio"
            sessionOverride={session}
            resolveTaskIdentifierOverride={async () => null}
          >
            <WorkspaceTasksCardContent
              selectedTaskKey="PAY-41"
              onOpenTask={vi.fn()}
              onCloseTask={onCloseTask}
            />
          </WorkspaceTasksSyncProvider>
        </QueryClientProvider>,
      );
      expect(screen.getByRole("heading", { level: 1, name: task.title })).toBeVisible();
      act(() => {
        void session.mutate({
          mutationId: "elsewhere",
          type: "tasks.delete",
          payload: { id: "t-41" },
        });
      });
      expect(await screen.findByRole("heading", { level: 1, name: heading })).toBeVisible();
      const cards = screen.getAllByRole("region", { name: "Your comment was not posted" });
      expect(cards.map((card) => card.querySelector(".sigo-rich-text")?.textContent)).toEqual([
        "I will test it on an iPad.",
        "Half a reply",
      ]);
      await user.click(within(cards[0]!).getByRole("button", { name: "Copy text" }));
      expect(await navigator.clipboard.readText()).toBe("I will test it **on an iPad**.");
      expect(within(cards[0]!).getByRole("button", { name: "Copied" })).toBeVisible();
      unmount();
    }
  });
});
