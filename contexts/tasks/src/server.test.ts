import { openNodeSqliteStore } from "@sigo/sqlite-store";
import { WorkspaceStoreKernel } from "@sigo/workspaces/server";
import { describe, expect, it } from "vitest";

import {
  CREATE_TASK_MUTATION,
  DELETE_TASK_MUTATION,
  TASKS_COLLECTION,
  createTaskResultSchema,
  formatTaskIdentifier,
} from "./contract.ts";
import { createTasksWorkspaceModule } from "./server.ts";

describe("createTasksWorkspaceModule", () => {
  it("creates title-only tasks with monotonic workspace-scoped numbers and never reuses deleted numbers", async () => {
    const store = openNodeSqliteStore(":memory:");
    try {
      const deletedEntities: string[] = [];
      const kernel = new WorkspaceStoreKernel({
        store,
        modules: [
          createTasksWorkspaceModule(),
          {
            name: "observer",
            hooks: {
              onEntityDeleted: (_ctx, event) => {
                deletedEntities.push(`${event.entityType}:${event.entityId}`);
              },
            },
          },
        ],
      });

      await kernel.applyRosterSnapshot(
        {
          workspaceId: "ws-1",
          workspaceKey: "PAY",
          rosterVersion: 1,
          deletedAt: null,
          members: [{ accountId: "owner-1", role: "owner" }],
        },
        { init: true },
      );

      const created1 = await kernel.executeMutation({
        accountId: "owner-1",
        mutationId: "m-1",
        type: CREATE_TASK_MUTATION,
        payload: { id: "task-1", title: "Wire WorkspaceStore" },
      });
      const parsed1 = createTaskResultSchema.parse(created1.result);
      expect(parsed1.task.id).toBe("task-1");
      expect(parsed1.task.number).toBe(1);
      expect(parsed1.task.identifier).toBe(formatTaskIdentifier("PAY", 1));
      expect(parsed1.task.title).toBe("Wire WorkspaceStore");

      // Delete task-1 and confirm lifecycle event fires post-commit.
      await kernel.executeMutation({
        accountId: "owner-1",
        mutationId: "m-del-1",
        type: DELETE_TASK_MUTATION,
        payload: { id: "task-1" },
      });
      expect(deletedEntities).toEqual(["task:task-1"]);

      // Second task gets number 2, never reusing 1.
      const created2 = await kernel.executeMutation({
        accountId: "owner-1",
        mutationId: "m-2",
        type: CREATE_TASK_MUTATION,
        payload: { id: "task-2", title: "Wire sync client" },
      });
      const parsed2 = createTaskResultSchema.parse(created2.result);
      expect(parsed2.task.number).toBe(2);
      expect(parsed2.task.identifier).toBe("PAY-2");

      // Snapshot returns only non-deleted tasks.
      const pull = await kernel.pull({ accountId: "owner-1", sinceSeq: 0 });
      expect(pull).toEqual({
        mode: "snapshot",
        seq: 3,
        workspaceKey: "PAY",
        role: "owner",
        collections: [
          {
            collection: TASKS_COLLECTION,
            items: [parsed2.task],
          },
        ],
      });
    } finally {
      store.close();
    }
  });
});
