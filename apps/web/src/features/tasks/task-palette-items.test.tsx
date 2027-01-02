import { TASK_SYNC_COLLECTIONS, tasksCollectionDescriptor } from "@sigo/tasks/client";
import {
  DEFAULT_TASK_STATUSES,
  TASKS_COLLECTION,
  TASK_STATUSES_COLLECTION,
  type TaskRow,
  type TaskStatusRow,
} from "@sigo/tasks/contract";
import type { Workspace } from "@sigo/workspaces/contract";
import { openWorkspaceSyncSession } from "@sigo/workspaces/headless";
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { setActiveWorkspaceTasksBridge } from "./active-workspace-tasks-bridge.ts";
import { useTaskPaletteSource } from "./task-palette-items.ts";

const NOW = 1_765_700_000_000;
const WORKSPACE: Workspace = {
  id: "ws-pay",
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

describe("useTaskPaletteSource", () => {
  afterEach(() => {
    cleanup();
    setActiveWorkspaceTasksBridge(null);
  });

  it("resolves a merged Task status to the live status name", async () => {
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
      createdBy: "acc-leen",
      createdAt: NOW,
      updatedAt: NOW,
      deletedAt: null,
      deletedBy: null,
    };
    const session = openWorkspaceSyncSession({
      workspaceId: WORKSPACE.id,
      serviceOrigin: "https://api.sigo.sh",
      getToken: () => "token",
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
            [TASK_STATUSES_COLLECTION]: statuses,
            [TASKS_COLLECTION]: [task],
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
    await session.localReady;
    setActiveWorkspaceTasksBridge({
      workspace: WORKSPACE,
      session,
      canMutate: true,
      openNewTask: () => undefined,
    });
    try {
      const { result } = renderHook(() => useTaskPaletteSource(true));
      expect(result.current.items).toHaveLength(1);
      expect(result.current.items[0]?.subtitle).toBe("Payments · Doing");
      expect(result.current.routeKey("task-1")).toBe("PAY-1");
      expect(session.getCollection(tasksCollectionDescriptor).get("task-1")?.title).toBe(
        "Fix Safari pay click",
      );
    } finally {
      session.close();
    }
  });
});
