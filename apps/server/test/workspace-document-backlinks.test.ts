import {
  CREATE_DOCUMENT_MUTATION,
  DELETE_DOCUMENT_MUTATION,
  DOCUMENT_RESTORE_WINDOW_MS,
  LIST_DOCUMENT_BACKLINKS_QUERY,
  createDocumentId,
  listDocumentBacklinksResultSchema,
} from "@sigo/documents/contract";
import { createWorkspaceDocumentsModule } from "@sigo/documents/server";
import { openNodeSqliteStore } from "@sigo/sqlite-store";
import {
  CREATE_TASK_MUTATION,
  DELETE_TASK_MUTATION,
  RESTORE_TASK_MUTATION,
  TASK_RESTORE_WINDOW_MS,
  UPDATE_TASK_MUTATION,
} from "@sigo/tasks/contract";
import { createTasksWorkspaceModule } from "@sigo/tasks/server";
import { CREATE_PROJECT_MUTATION } from "@sigo/workspaces/contract";
import { createProjectsWorkspaceModule, WorkspaceStoreKernel } from "@sigo/workspaces/server";
import { describe, expect, it } from "vitest";

const DAY_MS = 24 * 60 * 60 * 1000;

describe("WorkspaceStore document_backlinks across Documents, Tasks, and Projects", () => {
  it("tracks Task description backlinks with live status, hides on soft-delete, restores on undo, and purges rows", async () => {
    const store = openNodeSqliteStore(":memory:");
    let now = 1_765_700_000_000;
    try {
      const kernel = new WorkspaceStoreKernel({
        verifyOutgoing: true,
        store,
        now: () => now,
        modules: [
          createTasksWorkspaceModule(),
          createProjectsWorkspaceModule(),
          createWorkspaceDocumentsModule(),
        ],
      });

      await kernel.applyRosterSnapshot(
        {
          workspaceId: "ws-1",
          workspaceKey: "PAY",
          rosterVersion: 1,
          deletedAt: null,
          members: [{ accountId: "owner", role: "owner", name: "Leen" }],
        },
        { init: true },
      );

      const mutate = (type: string, payload: unknown) =>
        kernel.executeMutation({
          accountId: "owner",
          mutationId: crypto.randomUUID(),
          type,
          payload,
        });

      const targetDocId = createDocumentId(now);
      const sourceDocId = createDocumentId(now + 1);
      const taskId = crypto.randomUUID();
      const projectId = crypto.randomUUID();

      await mutate(CREATE_DOCUMENT_MUTATION, { id: targetDocId, title: "Checkout runbook" });
      await mutate(CREATE_DOCUMENT_MUTATION, { id: sourceDocId, title: "Incident log" });
      await mutate(CREATE_PROJECT_MUTATION, {
        id: projectId,
        name: "Safari checkout",
        summary: "Safari checkout rollout",
        status: "in_progress",
      });
      await mutate(CREATE_TASK_MUTATION, {
        id: taskId,
        title: "Safari pay button",
        statusId: "status_in_progress",
      });

      await kernel.applyEntityBodySnapshot({
        entityType: "task",
        entityId: taskId,
        bodyKind: "description",
        markdown: `Steps are in [Checkout runbook](sigo://document/${targetDocId}). Roll back first if pay stops.`,
      });
      now += 1_000;
      await kernel.applyEntityBodySnapshot({
        entityType: "project",
        entityId: projectId,
        bodyKind: "brief",
        markdown: `Brief: follow [Checkout runbook](sigo://document/${targetDocId}) for every release.`,
      });
      now += 1_000;
      await kernel.applyEntityBodySnapshot({
        entityType: "document",
        entityId: sourceDocId,
        bodyKind: "body",
        markdown: `Dec 9: rolled back with [Checkout runbook](sigo://document/${targetDocId}) in 6 minutes.`,
      });

      const all = listDocumentBacklinksResultSchema.parse(
        await kernel.query({
          accountId: "owner",
          type: LIST_DOCUMENT_BACKLINKS_QUERY,
          payload: targetDocId,
        }),
      );
      expect(all).toHaveLength(3);
      expect(all.find((row) => row.sourceType === "task")).toMatchObject({
        sourceType: "task",
        sourceId: taskId,
        taskKey: "PAY-1",
        taskNumber: 1,
        title: "Safari pay button",
        statusName: "In progress",
        statusCategory: "started",
        statusColor: "label-yellow",
        excerpt: "Steps are in Checkout runbook. Roll back first if pay stops.",
      });

      // Live Task status update reflects immediately in Backlinks.
      await mutate(UPDATE_TASK_MUTATION, {
        id: taskId,
        statusId: "status_accepted",
        title: "Safari pay fix",
      });
      const updated = listDocumentBacklinksResultSchema.parse(
        await kernel.query({
          accountId: "owner",
          type: LIST_DOCUMENT_BACKLINKS_QUERY,
          payload: targetDocId,
        }),
      );
      expect(updated.find((row) => row.sourceType === "task")).toMatchObject({
        title: "Safari pay fix",
        statusName: "Accepted",
        statusCategory: "completed",
        statusColor: "label-green",
      });

      // A Task stored in a merged status resolves to its live target in Backlinks.
      store.run(
        `INSERT INTO task_statuses (
           id, name, name_key, description, color, category, position,
           merged_into_id, deleted_at, created_by, updated_by,
           created_at, updated_at
         ) VALUES ('status_staging', 'Staging', 'staging', '', 'label-violet', 'started', 3,
           'status_accepted', NULL, '', '', 0, 0)`,
      );
      await mutate(UPDATE_TASK_MUTATION, { id: taskId, statusId: "status_staging" });
      const merged = listDocumentBacklinksResultSchema.parse(
        await kernel.query({
          accountId: "owner",
          type: LIST_DOCUMENT_BACKLINKS_QUERY,
          payload: targetDocId,
        }),
      );
      expect(merged.find((row) => row.sourceType === "task")).toMatchObject({
        statusName: "Accepted",
        statusCategory: "completed",
        statusColor: "label-green",
      });

      // Soft-delete Task -> immediately hidden from Backlinks.
      await mutate(DELETE_TASK_MUTATION, { id: taskId });
      const afterDelete = listDocumentBacklinksResultSchema.parse(
        await kernel.query({
          accountId: "owner",
          type: LIST_DOCUMENT_BACKLINKS_QUERY,
          payload: targetDocId,
        }),
      );
      expect(afterDelete.map((r) => r.sourceType).sort()).toEqual(["document", "project"]);

      // Restore Task -> immediately reappears in Backlinks.
      await mutate(RESTORE_TASK_MUTATION, { id: taskId });
      const afterRestore = listDocumentBacklinksResultSchema.parse(
        await kernel.query({
          accountId: "owner",
          type: LIST_DOCUMENT_BACKLINKS_QUERY,
          payload: targetDocId,
        }),
      );
      expect(afterRestore.map((r) => r.sourceType).sort()).toEqual(["document", "project", "task"]);

      // Purge Task after 30 days -> removes its document_backlinks row completely.
      await mutate(DELETE_TASK_MUTATION, { id: taskId });
      now += TASK_RESTORE_WINDOW_MS + DAY_MS;
      await kernel.onAlarm();
      expect(
        store.all(
          "SELECT * FROM document_backlinks WHERE source_type = 'task' AND source_id = ?",
          taskId,
        ),
      ).toEqual([]);

      // Purge target Document after 30 days -> removes remaining incoming backlinks rows completely.
      await mutate(DELETE_DOCUMENT_MUTATION, { id: targetDocId });
      now += DOCUMENT_RESTORE_WINDOW_MS + DAY_MS;
      await kernel.onAlarm();
      expect(
        store.all("SELECT * FROM document_backlinks WHERE target_document_id = ?", targetDocId),
      ).toEqual([]);
    } finally {
      store.close();
    }
  });
});
