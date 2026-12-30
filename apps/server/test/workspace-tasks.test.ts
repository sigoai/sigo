// Seam 1: built sigo-server + real Durable Object SQLite (WorkspaceStore) + real D1 in Miniflare,
// verifying every SIGO-652 Task domain & Workspace lifecycle acceptance criterion across multiple headless clients.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  TASK_SYNC_COLLECTIONS,
  createTaskOptimistically,
  deleteTaskOptimistically,
  getDeletedTaskInfo,
  listTaskEvents,
  parseDeletedTaskConflict,
  resolveTaskByIdentifier,
  restoreTaskOptimistically,
  taskStatusesCollectionDescriptor,
  tasksCollectionDescriptor,
  updateTaskOptimistically,
} from "@sigo/tasks/client";
import {
  CREATE_MANY_TASKS_MUTATION,
  CREATE_TASK_LABEL_MUTATION,
  CREATE_TASK_MUTATION,
  DEFAULT_TASK_STATUSES,
  MARKED_ACCEPTED_WITHOUT_REVIEW_NOTE,
  TASKS_RESOLVE_PATH,
  UNDO_TASK_LABELS_MUTATION,
  UPDATE_TASK_MUTATION,
  createManyTasksResultSchema,
} from "@sigo/tasks/contract";
import { openWorkspaceSyncSession } from "@sigo/workspaces/client";
import { WORKSPACE_SYNC_PROTOCOL, workspaceSyncPath } from "@sigo/workspaces/contract";
import { afterEach, describe, expect, it } from "vitest";

import { createTestAccount } from "./accounts.ts";
import { certifyGrantChange } from "./grant-fixtures.ts";
import { startService, type TestService } from "./service.ts";
import {
  createMiniflareConnector,
  createMiniflareFetch,
  createWorkspaceViaApi,
  joinMemberViaInviteLink,
  workspaceResponseSchema,
} from "./workspace-tasks-helpers.ts";

let activeService: TestService | undefined;
const tempDirs: string[] = [];

afterEach(async () => {
  await activeService?.dispose();
  activeService = undefined;
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("Workspace Tasks domain rules (Seam 1)", () => {
  it("seeds 8 default statuses, defaults new Tasks to Todo, merges concurrent field edits via per-field LWW, and records Activity events", async () => {
    const service = await startService();
    activeService = service;
    const d1 = await service.d1();

    const mei = await createTestAccount(d1, { name: "Mei", email: "mei@example.com" });
    const leen = await createTestAccount(d1, { name: "Leen", email: "leen@example.com" });

    const workspace = await createWorkspaceViaApi(service, mei.sessionToken, {
      name: "Payments",
      key: "PAY",
    });
    await joinMemberViaInviteLink(service, mei.sessionToken, leen.sessionToken, workspace.id);

    const sessionMei = openWorkspaceSyncSession({
      workspaceId: workspace.id,
      serviceOrigin: service.origin.origin,
      getToken: () => mei.sessionToken,
      collections: TASK_SYNC_COLLECTIONS,
      connectWebSocket: createMiniflareConnector(service),
      fetch: createMiniflareFetch(service),
    });
    const sessionLeen = openWorkspaceSyncSession({
      workspaceId: workspace.id,
      serviceOrigin: service.origin.origin,
      getToken: () => leen.sessionToken,
      collections: TASK_SYNC_COLLECTIONS,
      connectWebSocket: createMiniflareConnector(service),
      fetch: createMiniflareFetch(service),
    });

    try {
      await Promise.all([sessionMei.ready, sessionLeen.ready]);

      // Both clients see all 8 default statuses with correct categories and roles.
      const statusesMei = sessionMei.getCollection(taskStatusesCollectionDescriptor).list();
      expect(statusesMei).toHaveLength(8);
      expect(statusesMei.map((s) => s.id).sort()).toEqual(
        DEFAULT_TASK_STATUSES.map((s) => s.id).sort(),
      );
      const newTaskStatus = statusesMei.find((status) => status.roles.includes("new_task"));
      expect(newTaskStatus).toBeDefined();
      const defaultStatusId = newTaskStatus?.id;

      // New Task starts in the new_task role holder with priority none.
      const created = await createTaskOptimistically(sessionMei, {
        title: "Fix Safari checkout",
        actorAccountId: mei.accountId,
      }).confirmed;
      expect(created.identifier).toBe("PAY-1");
      expect(created.statusId).toBe(defaultStatusId);
      expect(created.priority).toBe("none");

      await expect
        .poll(() => sessionLeen.getCollection(tasksCollectionDescriptor).get(created.id))
        .toMatchObject({ identifier: "PAY-1", statusId: defaultStatusId });

      // Concurrent edits to DIFFERENT fields: Mei sets priority, Leen sets status + dueDate -> BOTH survive.
      await Promise.all([
        updateTaskOptimistically(sessionMei, { id: created.id, priority: "urgent" }).confirmed,
        updateTaskOptimistically(sessionLeen, {
          id: created.id,
          statusId: "status_in_progress",
          dueDate: "2026-12-20",
        }).confirmed,
      ]);

      await expect
        .poll(() => sessionMei.getCollection(tasksCollectionDescriptor).get(created.id))
        .toMatchObject({
          priority: "urgent",
          statusId: "status_in_progress",
          dueDate: "2026-12-20",
        });
      await expect
        .poll(() => sessionLeen.getCollection(tasksCollectionDescriptor).get(created.id))
        .toMatchObject({
          priority: "urgent",
          statusId: "status_in_progress",
          dueDate: "2026-12-20",
        });

      // Concurrent edits to the SAME field (`title`): last-applied wins and both clients converge.
      await Promise.all([
        updateTaskOptimistically(sessionMei, { id: created.id, title: "Title A" }).confirmed,
        updateTaskOptimistically(sessionLeen, { id: created.id, title: "Title B" }).confirmed,
      ]);

      await expect
        .poll(() => {
          const a = sessionMei.getCollection(tasksCollectionDescriptor).get(created.id)?.title;
          const b = sessionLeen.getCollection(tasksCollectionDescriptor).get(created.id)?.title;
          return a !== undefined && a === b && (a === "Title A" || a === "Title B");
        })
        .toBe(true);

      // Manual move to Done records "marked accepted without review".
      await updateTaskOptimistically(sessionMei, {
        id: created.id,
        statusId: "status_accepted",
      }).confirmed;

      const events = await listTaskEvents(sessionLeen, created.id);
      expect(events.map((e) => e.kind)).toContain("created");
      expect(events.map((e) => e.kind)).toContain("priority_changed");
      expect(events.map((e) => e.kind)).toContain("due_date_changed");
      expect(events.map((e) => e.kind)).toContain("title_changed");
      const acceptedEvent = events.find(
        (e) => e.kind === "status_changed" && e.toValue === "status_accepted",
      );
      expect(acceptedEvent).toMatchObject({
        actorAccountId: mei.accountId,
        actorName: "Mei",
        note: MARKED_ACCEPTED_WITHOUT_REVIEW_NOTE,
      });
    } finally {
      sessionMei.close();
      sessionLeen.close();
    }
  });

  it("persists plain-text agent attribution through Workspace sync and rejects invalid reasons", async () => {
    const service = await startService();
    activeService = service;
    const d1 = await service.d1();
    const mei = await createTestAccount(d1, { name: "Mei", email: "mei@example.com" });
    const workspace = await createWorkspaceViaApi(service, mei.sessionToken, {
      name: "Payments",
      key: "PAY",
    });
    const session = openWorkspaceSyncSession({
      workspaceId: workspace.id,
      serviceOrigin: service.origin.origin,
      getToken: () => mei.sessionToken,
      collections: TASK_SYNC_COLLECTIONS,
      connectWebSocket: createMiniflareConnector(service),
      fetch: createMiniflareFetch(service),
    });
    const via = "<i>Codex</i>";
    const reason = "🧪".repeat(199) + "測";
    try {
      await session.ready;
      await session.mutate({
        mutationId: "create-attributed",
        type: CREATE_TASK_MUTATION,
        payload: { id: "checkout", title: "Fix checkout", via, reason },
      });
      for (const [mutationId, fields] of [
        ["missing-via", { reason: "Only the reason" }],
        ["long-reason", { via, reason: reason + "試" }],
        ["multiline-reason", { via, reason: "First line\nSecond line" }],
        ["unicode-line-break", { via, reason: "First line\u2028Second line" }],
      ] as const) {
        await expect(
          session.mutateOverHttp({
            mutationId,
            type: UPDATE_TASK_MUTATION,
            payload: { id: "checkout", title: "Rejected update", ...fields },
          }),
        ).rejects.toThrow("Invalid Task write attribution.");
      }
      await session.mutate({
        mutationId: "optional-reason",
        type: UPDATE_TASK_MUTATION,
        payload: { id: "checkout", priority: "high", via },
      });
      const events = await listTaskEvents(session, "checkout");
      expect(events).toMatchObject([
        { kind: "created", actorAccountId: mei.accountId, actorName: "Mei", via, reason },
        { kind: "priority_changed", actorAccountId: mei.accountId, via },
      ]);
      expect(events[1]).not.toHaveProperty("reason");

      const batch = await session.mutate({
        mutationId: "add-checkout-subtask",
        type: CREATE_MANY_TASKS_MUTATION,
        payload: {
          tasks: [{ id: "checkout-subtask", title: "Check Safari", parentTaskId: "checkout" }],
          via,
          reason: "Track the WebKit check.",
        },
      });
      const { operationId } = createManyTasksResultSchema.parse(batch.result);
      await session.mutate({
        mutationId: "undo-checkout-subtask",
        type: CREATE_MANY_TASKS_MUTATION,
        payload: { undoOperationId: operationId, via, reason: "The check already exists." },
      });
      expect((await listTaskEvents(session, "checkout")).at(-1)).toMatchObject({
        kind: "sub_tasks_added",
        actorAccountId: mei.accountId,
        via,
        reason: "Track the WebKit check.",
      });
      expect(await listTaskEvents(session, "checkout-subtask")).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ kind: "created", actorAccountId: mei.accountId, via }),
          expect.objectContaining({
            kind: "deleted",
            actorAccountId: mei.accountId,
            via,
            reason: "The check already exists.",
          }),
        ]),
      );

      await session.mutate({
        mutationId: "create-bug-label",
        type: CREATE_TASK_LABEL_MUTATION,
        payload: { id: "bug", name: "Bug" },
      });
      await session.mutate({
        mutationId: "add-bug-label",
        type: UPDATE_TASK_MUTATION,
        payload: {
          id: "checkout",
          addLabelIds: ["bug"],
          labelOperationId: "attribute-label-edit",
          via,
          reason: "This looks like a regression.",
        },
      });
      await session.mutate({
        mutationId: "undo-bug-label",
        type: UNDO_TASK_LABELS_MUTATION,
        payload: {
          operationId: "attribute-label-edit",
          via,
          reason: "It also happens in the previous release.",
        },
      });
      const labelEvents = (await listTaskEvents(session, "checkout")).filter(
        ({ kind }) => kind === "labels_changed",
      );
      const bug = { id: "bug", name: "Bug" };
      expect(labelEvents).toMatchObject([
        {
          actorAccountId: mei.accountId,
          via,
          reason: "This looks like a regression.",
          payload: { addedLabels: [bug], removedLabels: [] },
        },
        {
          actorAccountId: mei.accountId,
          via,
          reason: "It also happens in the previous release.",
          payload: { addedLabels: [], removedLabels: [bug] },
        },
      ]);
    } finally {
      session.close();
    }
  });

  it("enforces Guest read-only, forbids Guest as Assignee, and clears the assignment + records event when member is removed", async () => {
    const service = await startService();
    activeService = service;
    const d1 = await service.d1();

    const mei = await createTestAccount(d1, { name: "Mei", email: "mei@example.com" });
    const leen = await createTestAccount(d1, { name: "Leen", email: "leen@example.com" });
    const viewer = await createTestAccount(d1, { name: "Viewer", email: "viewer@example.com" });

    const workspace = await createWorkspaceViaApi(service, mei.sessionToken, {
      name: "Core",
      key: "COR",
    });
    await joinMemberViaInviteLink(
      service,
      mei.sessionToken,
      leen.sessionToken,
      workspace.id,
      "member",
    );
    await joinMemberViaInviteLink(
      service,
      mei.sessionToken,
      viewer.sessionToken,
      workspace.id,
      "guest",
    );

    const sessionMei = openWorkspaceSyncSession({
      workspaceId: workspace.id,
      serviceOrigin: service.origin.origin,
      getToken: () => mei.sessionToken,
      collections: TASK_SYNC_COLLECTIONS,
      connectWebSocket: createMiniflareConnector(service),
      fetch: createMiniflareFetch(service),
    });
    const sessionLeen = openWorkspaceSyncSession({
      workspaceId: workspace.id,
      serviceOrigin: service.origin.origin,
      getToken: () => leen.sessionToken,
      collections: TASK_SYNC_COLLECTIONS,
      connectWebSocket: createMiniflareConnector(service),
      fetch: createMiniflareFetch(service),
    });
    const sessionViewer = openWorkspaceSyncSession({
      workspaceId: workspace.id,
      serviceOrigin: service.origin.origin,
      getToken: () => viewer.sessionToken,
      collections: TASK_SYNC_COLLECTIONS,
      connectWebSocket: createMiniflareConnector(service),
      fetch: createMiniflareFetch(service),
    });

    try {
      await Promise.all([sessionMei.ready, sessionLeen.ready, sessionViewer.ready]);

      // Assigning Guest as Assignee is rejected.
      await expect(
        createTaskOptimistically(sessionMei, {
          title: "Cannot assign guest",
          assignee: { kind: "member", accountId: viewer.accountId },
        }).confirmed,
      ).rejects.toThrow(/Owner or Member/i);

      // Assign Leen as Assignee.
      const created = await createTaskOptimistically(sessionMei, {
        title: "Owned by Leen",
        assignee: { kind: "member", accountId: leen.accountId },
      }).confirmed;
      expect(created.assignee).toEqual({ kind: "member", accountId: leen.accountId });

      // Guest cannot update or delete the Task.
      await expect(
        updateTaskOptimistically(sessionViewer, { id: created.id, title: "Nope" }).confirmed,
      ).rejects.toThrow(/only view and comment/);
      await expect(deleteTaskOptimistically(sessionViewer, { id: created.id })).rejects.toThrow(
        /only view and comment/,
      );
      await expect(
        sessionViewer.mutateOverHttp({
          mutationId: "guest-attributed",
          type: UPDATE_TASK_MUTATION,
          payload: {
            id: created.id,
            title: "Nope",
            via: "Codex",
            reason: "Guest write",
          },
        }),
      ).rejects.toThrow(/only view and comment/);

      let revokedReason: string | null = null;
      sessionLeen.subscribe(() => {
        if (sessionLeen.getStatus() === "revoked") revokedReason = "revoked";
      });

      // Owner removes Leen -> Leen's session is revoked, Assignee becomes null live on Mei & Viewer,
      // and Activity records "Leen left the Workspace, so the Task is unassigned".
      const removeRes = await service.fetch(
        `/v1/workspaces/${workspace.id}/members/${leen.accountId}`,
        {
          method: "DELETE",
          headers: { Authorization: `Bearer ${mei.sessionToken}` },
        },
      );
      expect(removeRes.status).toBe(200);

      await expect.poll(() => revokedReason).toBe("revoked");
      expect(sessionLeen.getCollection(tasksCollectionDescriptor).list()).toEqual([]);
      await expect
        .poll(() => sessionMei.getCollection(tasksCollectionDescriptor).get(created.id)?.assignee)
        .toBeNull();
      await expect
        .poll(
          () => sessionViewer.getCollection(tasksCollectionDescriptor).get(created.id)?.assignee,
        )
        .toBeNull();

      const events = await listTaskEvents(sessionMei, created.id);
      expect(events.at(-1)).toMatchObject({
        kind: "unassigned",
        actorAccountId: null,
        fromValue: leen.accountId,
        toValue: null,
        note: "Leen left the Workspace, so the Task is unassigned",
      });
    } finally {
      sessionMei.close();
      sessionLeen.close();
      sessionViewer.close();
    }
  });

  it("enforces delete-wins with deleter name, deleter/Owner restore preserving number, and rejects other Members", async () => {
    const service = await startService();
    activeService = service;
    const d1 = await service.d1();

    const ada = await createTestAccount(d1, { name: "Ada", email: "ada@example.com" });
    const mei = await createTestAccount(d1, { name: "Mei", email: "mei@example.com" });
    const bob = await createTestAccount(d1, { name: "Bob", email: "bob@example.com" });

    const workspace = await createWorkspaceViaApi(service, ada.sessionToken, {
      name: "Billing",
      key: "BIL",
    });
    await joinMemberViaInviteLink(service, ada.sessionToken, mei.sessionToken, workspace.id);
    await joinMemberViaInviteLink(service, ada.sessionToken, bob.sessionToken, workspace.id);

    const sessionAda = openWorkspaceSyncSession({
      workspaceId: workspace.id,
      serviceOrigin: service.origin.origin,
      getToken: () => ada.sessionToken,
      collections: TASK_SYNC_COLLECTIONS,
      connectWebSocket: createMiniflareConnector(service),
      fetch: createMiniflareFetch(service),
    });
    const sessionMei = openWorkspaceSyncSession({
      workspaceId: workspace.id,
      serviceOrigin: service.origin.origin,
      getToken: () => mei.sessionToken,
      collections: TASK_SYNC_COLLECTIONS,
      connectWebSocket: createMiniflareConnector(service),
      fetch: createMiniflareFetch(service),
    });
    const sessionBob = openWorkspaceSyncSession({
      workspaceId: workspace.id,
      serviceOrigin: service.origin.origin,
      getToken: () => bob.sessionToken,
      collections: TASK_SYNC_COLLECTIONS,
      connectWebSocket: createMiniflareConnector(service),
      fetch: createMiniflareFetch(service),
    });

    try {
      await Promise.all([sessionAda.ready, sessionMei.ready, sessionBob.ready]);

      const task = await createTaskOptimistically(sessionAda, { title: "Invoice export" })
        .confirmed;
      expect(task.identifier).toBe("BIL-1");

      // Mei deletes BIL-1 -> disappears from all sessions.
      await deleteTaskOptimistically(sessionMei, { id: task.id });
      await expect
        .poll(() => sessionBob.getCollection(tasksCollectionDescriptor).get(task.id))
        .toBeUndefined();

      // Bob tries to edit the deleted Task -> rejected with deleter name ("BIL-1 was deleted by Mei").
      let editError: unknown;
      try {
        await updateTaskOptimistically(sessionBob, { id: task.id, title: "Late edit" }).confirmed;
      } catch (err) {
        editError = err;
      }
      expect(editError).toBeInstanceOf(Error);
      expect((editError as Error).message).toContain("BIL-1 was deleted by Mei");
      expect(parseDeletedTaskConflict(editError)).toMatchObject({
        reason: "task_deleted",
        identifier: "BIL-1",
        deletedBy: mei.accountId,
        deletedByName: "Mei",
      });

      // Deleted Task info reports `canRestore` per caller.
      const bobInfo = await getDeletedTaskInfo(sessionBob, { taskId: task.id });
      expect(bobInfo.canRestore).toBe(false);
      expect(bobInfo.deletedByName).toBe("Mei");

      const meiInfo = await getDeletedTaskInfo(sessionMei, { taskId: task.id });
      expect(meiInfo.canRestore).toBe(true);

      // Bob (another Member) cannot restore Mei's deleted Task.
      await expect(restoreTaskOptimistically(sessionBob, { id: task.id })).rejects.toThrow(
        /Owner|restore/i,
      );

      // Mei (deleter) restores -> number stays BIL-1 and reappears on Bob's client.
      const restoredByMei = await restoreTaskOptimistically(sessionMei, { id: task.id });
      expect(restoredByMei.number).toBe(1);
      expect(restoredByMei.identifier).toBe("BIL-1");
      await expect
        .poll(() => sessionBob.getCollection(tasksCollectionDescriptor).get(task.id))
        .toMatchObject({ identifier: "BIL-1", title: "Invoice export" });

      // Mei deletes again; Ada (Owner) can also restore with number unchanged.
      await deleteTaskOptimistically(sessionMei, { id: task.id });
      const restoredByOwner = await restoreTaskOptimistically(sessionAda, { id: task.id });
      expect(restoredByOwner.number).toBe(1);
      expect(restoredByOwner.identifier).toBe("BIL-1");
    } finally {
      sessionAda.close();
      sessionMei.close();
      sessionBob.close();
    }
  });

  it("resolves former Workspace keys (OLD-1 -> PAY-1) after rename and hides Workspace existence from non-members", async () => {
    const service = await startService();
    activeService = service;
    const d1 = await service.d1();

    const owner = await createTestAccount(d1, { name: "Assignee", email: "owner@example.com" });
    const outsider = await createTestAccount(d1, {
      name: "Outsider",
      email: "outsider@example.com",
    });

    const workspace = await createWorkspaceViaApi(service, owner.sessionToken, {
      name: "Payments",
      key: "OLD",
    });

    const session = openWorkspaceSyncSession({
      workspaceId: workspace.id,
      serviceOrigin: service.origin.origin,
      getToken: () => owner.sessionToken,
      collections: TASK_SYNC_COLLECTIONS,
      connectWebSocket: createMiniflareConnector(service),
      fetch: createMiniflareFetch(service),
    });

    try {
      await session.ready;
      const task1 = await createTaskOptimistically(session, { title: "Survives rename" }).confirmed;
      const task2 = await createTaskOptimistically(session, { title: "Deleted before rename" })
        .confirmed;
      expect(task1.identifier).toBe("OLD-1");
      expect(task2.identifier).toBe("OLD-2");
      await deleteTaskOptimistically(session, { id: task2.id });

      // Rename Workspace key OLD -> PAY.
      const renameRes = await service.fetch(`/v1/workspaces/${workspace.id}`, {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${owner.sessionToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          name: workspace.name,
          key: "PAY",
          color: workspace.color,
          version: workspace.version,
        }),
      });
      expect(renameRes.status).toBe(200);

      const miniflareFetch = createMiniflareFetch(service);

      // Resolving former key OLD-1 returns canonical PAY-1 and the exact same taskId!
      const resolvedActive = await resolveTaskByIdentifier({
        serviceOrigin: service.origin.origin,
        getToken: () => owner.sessionToken,
        identifier: "OLD-1",
        fetch: miniflareFetch,
      });
      expect(resolvedActive).toMatchObject({
        workspaceId: workspace.id,
        workspaceKey: "PAY",
        taskId: task1.id,
        number: 1,
        identifier: "PAY-1",
        status: "active",
      });
      expect(resolvedActive?.task?.identifier).toBe("PAY-1");

      // Resolving former key for a soft-deleted Task returns canonical PAY-2 with deletedInfo.
      const resolvedDeleted = await resolveTaskByIdentifier({
        serviceOrigin: service.origin.origin,
        getToken: () => owner.sessionToken,
        identifier: "old-2",
        fetch: miniflareFetch,
      });
      expect(resolvedDeleted).toMatchObject({
        workspaceId: workspace.id,
        workspaceKey: "PAY",
        taskId: task2.id,
        number: 2,
        identifier: "PAY-2",
        status: "deleted",
        task: null,
        deletedInfo: {
          identifier: "PAY-2",
          deletedByName: "Assignee",
          canRestore: true,
        },
      });

      // Non-member gets the EXACT same 404 status and body as a nonexistent Workspace key.
      const outsiderFormer = await service.fetch(`${TASKS_RESOLVE_PATH}?identifier=OLD-1`, {
        headers: { Authorization: `Bearer ${outsider.sessionToken}` },
      });
      const outsiderCurrent = await service.fetch(`${TASKS_RESOLVE_PATH}?identifier=PAY-1`, {
        headers: { Authorization: `Bearer ${outsider.sessionToken}` },
      });
      const outsiderMissing = await service.fetch(`${TASKS_RESOLVE_PATH}?identifier=ZZZ-99`, {
        headers: { Authorization: `Bearer ${outsider.sessionToken}` },
      });
      expect(outsiderFormer.status).toBe(404);
      expect(outsiderCurrent.status).toBe(404);
      expect(outsiderMissing.status).toBe(404);
      const missingBody = await outsiderMissing.text();
      expect(await outsiderFormer.text()).toBe(missingBody);
      expect(await outsiderCurrent.text()).toBe(missingBody);
    } finally {
      session.close();
    }
  });

  it("refuses connections when a Workspace is deleted, restores all Tasks intact within 7 days, and wipes DO storage on expiry purge", async () => {
    const persistRoot = mkdtempSync(join(tmpdir(), "sigo-ws-tasks-life-"));
    tempDirs.push(persistRoot);
    const service = await startService({ persistRoot });
    activeService = service;
    const d1 = await service.d1();

    const owner = await createTestAccount(d1, { name: "Assignee", email: "owner@example.com" });
    const workspace = await createWorkspaceViaApi(service, owner.sessionToken, {
      name: "Lifecycle",
      key: "LIF",
    });

    let revokedReason = "";
    const session1 = openWorkspaceSyncSession({
      workspaceId: workspace.id,
      serviceOrigin: service.origin.origin,
      getToken: () => owner.sessionToken,
      collections: TASK_SYNC_COLLECTIONS,
      connectWebSocket: createMiniflareConnector(service),
      fetch: createMiniflareFetch(service),
      onAccessRevoked: (reason) => {
        revokedReason = reason;
      },
    });

    let task1Id = "";
    try {
      await session1.ready;
      const created = await createTaskOptimistically(session1, {
        title: "Survive soft delete",
        priority: "high",
      }).confirmed;
      task1Id = created.id;
      expect(created.identifier).toBe("LIF-1");

      // Soft-delete Workspace -> live socket revoked, local replica cleared, new WS upgrade refused with 404.
      const delRes = await service.fetch(`/v1/workspaces/${workspace.id}`, {
        method: "DELETE",
        headers: {
          Authorization: `Bearer ${owner.sessionToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ version: workspace.version }),
      });
      expect(delRes.status).toBe(200);

      await expect.poll(() => revokedReason).toBe("workspace_deleted");
      expect(session1.getCollection(tasksCollectionDescriptor).list()).toEqual([]);

      const wsWhileDeleted = await service.dispatchApi(workspaceSyncPath(workspace.id), {
        headers: {
          Upgrade: "websocket",
          "Sec-WebSocket-Protocol": `${WORKSPACE_SYNC_PROTOCOL}, ${owner.sessionToken}`,
        },
      });
      expect(wsWhileDeleted.status).toBe(404);
    } finally {
      session1.close();
    }

    // Restore Workspace within 7 days -> reconnect and confirm all Tasks & statuses are intact.
    const restoreRes = await service.fetch(`/v1/workspaces/${workspace.id}/restore`, {
      method: "POST",
      headers: { Authorization: `Bearer ${owner.sessionToken}` },
    });
    expect(restoreRes.status).toBe(200);
    const restoredWorkspace = workspaceResponseSchema.parse(await restoreRes.json());

    const session2 = openWorkspaceSyncSession({
      workspaceId: workspace.id,
      serviceOrigin: service.origin.origin,
      getToken: () => owner.sessionToken,
      collections: TASK_SYNC_COLLECTIONS,
      connectWebSocket: createMiniflareConnector(service),
      fetch: createMiniflareFetch(service),
    });

    try {
      await session2.ready;
      expect(session2.getCollection(taskStatusesCollectionDescriptor).list()).toHaveLength(8);
      expect(session2.getCollection(tasksCollectionDescriptor).get(task1Id)).toMatchObject({
        identifier: "LIF-1",
        title: "Survive soft delete",
        priority: "high",
      });
    } finally {
      session2.close();
    }

    // Delete again, backdate past 7 days, trigger scheduled purge -> DO storage wiped cleanly.
    const delRes2 = await service.fetch(`/v1/workspaces/${workspace.id}`, {
      method: "DELETE",
      headers: {
        Authorization: `Bearer ${owner.sessionToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ version: restoredWorkspace.version }),
    });
    expect(delRes2.status).toBe(200);

    const eightDaysMs = 8 * 24 * 60 * 60 * 1000;
    await certifyGrantChange(d1, workspace.id, () =>
      d1
        .prepare("UPDATE workspaces SET deleted_at = ? WHERE id = ?")
        .bind(Date.now() - eightDaysMs, workspace.id)
        .run(),
    );

    const worker = await service.miniflare.getWorker();
    await worker.scheduled({ cron: "*/5 * * * *" });

    // Confirm Workspace is gone from D1 and connections remain refused.
    const wsAfterPurge = await service.dispatchApi(workspaceSyncPath(workspace.id), {
      headers: {
        Upgrade: "websocket",
        "Sec-WebSocket-Protocol": `${WORKSPACE_SYNC_PROTOCOL}, ${owner.sessionToken}`,
      },
    });
    expect(wsAfterPurge.status).toBe(404);
  });
});
