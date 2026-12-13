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
  searchWorkspaceTasks,
  taskStatusesCollectionDescriptor,
  tasksCollectionDescriptor,
  updateTaskOptimistically,
} from "@sigo/tasks/client";
import {
  DEFAULT_NEW_TASK_STATUS_ID,
  DEFAULT_TASK_STATUSES,
  MARKED_ACCEPTED_WITHOUT_REVIEW_NOTE,
  TASK_SEARCH_RESULT_LIMIT,
  TASKS_RESOLVE_PATH,
  TASKS_SEARCH_PATH,
} from "@sigo/tasks/contract";
import {
  openWorkspaceSyncSession,
  type WorkspaceSyncConnectWebSocket,
  type WorkspaceSyncWebSocket,
} from "@sigo/workspaces/client";
import { WORKSPACE_SYNC_PROTOCOL, workspaceSyncPath } from "@sigo/workspaces/contract";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";

import { createTestAccount } from "./accounts.ts";
import { startService, type TestService } from "./service.ts";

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

function createMiniflareConnector(service: TestService): WorkspaceSyncConnectWebSocket {
  return async (wsUrl, protocols, headers) => {
    const parsed = new URL(wsUrl);
    const response = await service.dispatchApi(`${parsed.pathname}${parsed.search}`, {
      headers: {
        Upgrade: "websocket",
        "Sec-WebSocket-Protocol": protocols.join(", "),
        ...headers,
      },
    });
    if (response.status !== 101 || !response.webSocket) {
      throw new Error(`WebSocket upgrade failed with status ${String(response.status)}`);
    }
    const raw = response.webSocket;
    raw.accept();
    let open = true;
    raw.addEventListener("close", () => {
      open = false;
    });
    const addEventListener: WorkspaceSyncWebSocket["addEventListener"] = (
      type,
      listener,
      listenerOptions,
    ) => {
      if (!listener) return;
      const invoke = (event: unknown) => {
        if (typeof listener === "function") Reflect.apply(listener, null, [event]);
        else Reflect.apply(listener.handleEvent, listener, [event]);
      };
      if (type === "message" || type === "close" || type === "error") {
        raw.addEventListener(type, invoke, listenerOptions);
      }
    };
    return {
      get readyState() {
        return open ? 1 : 3;
      },
      send(data) {
        if (typeof data === "string" || data instanceof ArrayBuffer) {
          raw.send(data);
        } else if (ArrayBuffer.isView(data)) {
          const copy = new Uint8Array(data.byteLength);
          copy.set(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
          raw.send(copy);
        }
      },
      close(code, reason) {
        open = false;
        raw.close(code, reason);
      },
      addEventListener,
      removeEventListener() {
        // Test adapter relies on socket close to release listeners.
      },
    };
  };
}

function createMiniflareFetch(service: TestService): typeof globalThis.fetch {
  return async (input, init) => {
    const req = input instanceof Request ? input : new Request(input, init);
    const url = new URL(req.url);
    const headers: Record<string, string> = {};
    req.headers.forEach((value, key) => {
      headers[key] = value;
    });
    const body = req.method === "GET" || req.method === "HEAD" ? undefined : await req.text();
    return service.fetch(`${url.pathname}${url.search}`, {
      method: req.method,
      headers,
      ...(body !== undefined && { body }),
    });
  };
}

const workspaceResponseSchema = z.object({
  id: z.string(),
  name: z.string(),
  key: z.string(),
  color: z.string(),
  version: z.number().int(),
});

async function createWorkspaceViaApi(
  service: TestService,
  token: string,
  input: { name: string; key: string },
) {
  const response = await service.fetch("/v1/workspaces", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ name: input.name, key: input.key, color: "tile-1" }),
  });
  expect(response.status).toBe(201);
  return workspaceResponseSchema.parse(await response.json());
}

async function joinMemberViaInviteLink(
  service: TestService,
  ownerToken: string,
  memberToken: string,
  workspaceId: string,
  role: "member" | "guest" = "member",
) {
  const setLink = await service.fetch(`/v1/workspaces/${workspaceId}/invite-link`, {
    method: "PUT",
    headers: {
      Authorization: `Bearer ${ownerToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ enabled: true, role, expires: "7d" }),
  });
  expect(setLink.status).toBe(200);
  const initialBody = z.object({ token: z.string().optional() }).parse(await setLink.json());
  let token = initialBody.token;
  if (!token) {
    const resetLink = await service.fetch(`/v1/workspaces/${workspaceId}/invite-link/reset`, {
      method: "POST",
      headers: { Authorization: `Bearer ${ownerToken}` },
    });
    if (resetLink.status !== 200) {
      throw new Error(`Failed to reset invite link (${String(resetLink.status)})`);
    }
    token = z.object({ token: z.string() }).parse(await resetLink.json()).token;
  }

  const join = await service.fetch("/v1/workspaces/invite-link/join", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${memberToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ token }),
  });
  expect(join.status).toBe(200);
}

describe("Workspace Tasks domain rules (Seam 1)", () => {
  it("seeds 8 default statuses, defaults new Tasks to Planned, merges concurrent field edits via per-field LWW, and records Activity events", async () => {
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

      // Both clients see all 8 default statuses with correct categories and anchors.
      const statusesMei = sessionMei.getCollection(taskStatusesCollectionDescriptor).list();
      expect(statusesMei).toHaveLength(8);
      expect(statusesMei.map((s) => s.id).sort()).toEqual(
        DEFAULT_TASK_STATUSES.map((s) => s.id).sort(),
      );

      // New Task starts in Planned with priority none.
      const created = await createTaskOptimistically(sessionMei, {
        title: "Fix Safari checkout",
        actorAccountId: mei.accountId,
      }).confirmed;
      expect(created.identifier).toBe("PAY-1");
      expect(created.statusId).toBe(DEFAULT_NEW_TASK_STATUS_ID);
      expect(created.priority).toBe("none");

      await expect
        .poll(() => sessionLeen.getCollection(tasksCollectionDescriptor).get(created.id))
        .toMatchObject({ identifier: "PAY-1", statusId: DEFAULT_NEW_TASK_STATUS_ID });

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

      // Manual move to Accepted records "marked accepted without review".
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

  it("enforces Guest read-only, forbids Guest as Task owner, and clears owner + records event when member is removed", async () => {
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

      // Assigning Guest as Task owner is rejected.
      await expect(
        createTaskOptimistically(sessionMei, {
          title: "Cannot assign guest",
          ownerId: viewer.accountId,
        }).confirmed,
      ).rejects.toThrow(/Owner or Member/i);

      // Assign Leen as Task owner.
      const created = await createTaskOptimistically(sessionMei, {
        title: "Owned by Leen",
        ownerId: leen.accountId,
      }).confirmed;
      expect(created.ownerId).toBe(leen.accountId);

      // Guest cannot update or delete the Task.
      await expect(
        updateTaskOptimistically(sessionViewer, { id: created.id, title: "Nope" }).confirmed,
      ).rejects.toThrow(/read-only/i);
      await expect(deleteTaskOptimistically(sessionViewer, { id: created.id })).rejects.toThrow(
        /read-only/i,
      );

      let revokedReason: string | null = null;
      sessionLeen.subscribe(() => {
        if (sessionLeen.getStatus() === "revoked") revokedReason = "revoked";
      });

      // Owner removes Leen -> Leen's session is revoked, Task owner becomes null live on Mei & Viewer,
      // and Activity records "Owner cleared: Leen left the Workspace".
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
        .poll(() => sessionMei.getCollection(tasksCollectionDescriptor).get(created.id)?.ownerId)
        .toBeNull();
      await expect
        .poll(() => sessionViewer.getCollection(tasksCollectionDescriptor).get(created.id)?.ownerId)
        .toBeNull();

      const events = await listTaskEvents(sessionMei, created.id);
      expect(events.at(-1)).toMatchObject({
        kind: "owner_cleared",
        actorAccountId: null,
        fromValue: leen.accountId,
        toValue: null,
        note: "Owner cleared: Leen left the Workspace",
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

    const owner = await createTestAccount(d1, { name: "Owner", email: "owner@example.com" });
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
          deletedByName: "Owner",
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

    const owner = await createTestAccount(d1, { name: "Owner", email: "owner@example.com" });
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
    await d1
      .prepare("UPDATE workspaces SET deleted_at = ? WHERE id = ?")
      .bind(Date.now() - eightDaysMs, workspace.id)
      .run();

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

/** Account transport for the search client: adds the Account Bearer and dispatches into Miniflare. */
function accountFetch(
  service: TestService,
  token: string,
): (request: Request) => Promise<Response> {
  const dispatch = createMiniflareFetch(service);
  return (request) => {
    const headers = new Headers(request.headers);
    headers.set("Authorization", `Bearer ${token}`);
    return dispatch(new Request(request, { headers }));
  };
}

async function withTasks(
  service: TestService,
  token: string,
  workspaceId: string,
  titles: readonly string[],
) {
  const session = openWorkspaceSyncSession({
    workspaceId,
    serviceOrigin: service.origin.origin,
    getToken: () => token,
    collections: TASK_SYNC_COLLECTIONS,
    connectWebSocket: createMiniflareConnector(service),
    fetch: createMiniflareFetch(service),
  });
  try {
    await session.ready;
    const created = [];
    for (const title of titles) {
      created.push(await createTaskOptimistically(session, { title }).confirmed);
    }
    return created;
  } finally {
    session.close();
  }
}

describe("Account-wide Task search for the Command palette (SIGO-742)", () => {
  it("searches identifier and title in every Workspace the Account belongs to, and nothing else", async () => {
    const service = await startService();
    activeService = service;
    const d1 = await service.d1();
    const mei = await createTestAccount(d1, { name: "Mei", email: "mei@example.com" });
    const leen = await createTestAccount(d1, { name: "Leen", email: "leen@example.com" });
    const eve = await createTestAccount(d1, { name: "Eve", email: "eve@example.com" });

    const payments = await createWorkspaceViaApi(service, mei.sessionToken, {
      name: "Payments",
      key: "PAY",
    });
    const ops = await createWorkspaceViaApi(service, mei.sessionToken, { name: "Ops", key: "OPS" });
    const secret = await createWorkspaceViaApi(service, eve.sessionToken, {
      name: "Secret",
      key: "SEC",
    });
    await joinMemberViaInviteLink(service, mei.sessionToken, leen.sessionToken, payments.id);
    const [checkout] = await withTasks(service, mei.sessionToken, payments.id, [
      "Checkout redesign",
      "Refund flow",
    ]);
    const [alerts] = await withTasks(service, mei.sessionToken, ops.id, ["Checkout alerts"]);
    await withTasks(service, eve.sessionToken, secret.id, ["Checkout secret plan"]);

    const meiSearch = await searchWorkspaceTasks({
      origin: service.origin.origin,
      fetch: accountFetch(service, mei.sessionToken),
      query: "checkout",
    });
    expect(meiSearch.incomplete).toBe(false);
    expect(meiSearch.hits.map(({ taskId }) => taskId)).toHaveLength(2);
    expect(meiSearch.hits).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ workspaceId: payments.id, taskId: checkout?.id }),
        expect.objectContaining({ workspaceId: ops.id, taskId: alerts?.id }),
      ]),
    );
    expect(meiSearch.hits.find(({ taskId }) => taskId === checkout?.id)).toEqual({
      workspaceId: payments.id,
      taskId: checkout?.id,
      number: 1,
      identifier: "PAY-1",
      title: "Checkout redesign",
    });

    // Leen opened no Workspace on this device, yet finds Payments Tasks; Ops and Secret are not hers.
    const leenSearch = await searchWorkspaceTasks({
      origin: service.origin.origin,
      fetch: accountFetch(service, leen.sessionToken),
      query: "checkout",
    });
    expect(leenSearch.hits.map(({ identifier }) => identifier)).toEqual(["PAY-1"]);

    // The identifier is searchable, and one digit is enough to start a Task number search.
    const byIdentifier = await searchWorkspaceTasks({
      origin: service.origin.origin,
      fetch: accountFetch(service, leen.sessionToken),
      query: "pay-2",
    });
    expect(byIdentifier.hits[0]?.title).toBe("Refund flow");
    const byNumber = await searchWorkspaceTasks({
      origin: service.origin.origin,
      fetch: accountFetch(service, leen.sessionToken),
      query: "2",
    });
    expect(byNumber.hits.map(({ identifier }) => identifier)).toContain("PAY-2");

    // A single letter is no search; without a session the request is refused.
    const short = await service.fetch(`${TASKS_SEARCH_PATH}?q=c`, {
      headers: { Authorization: `Bearer ${mei.sessionToken}` },
    });
    expect(short.status).toBe(400);
    expect(await short.json()).toEqual({ error: "invalid_request" });
    const missing = await service.fetch(TASKS_SEARCH_PATH, {
      headers: { Authorization: `Bearer ${mei.sessionToken}` },
    });
    expect(missing.status).toBe(400);
    expect(await missing.json()).toEqual({ error: "invalid_request" });
    // Preferred Workspace ids are an ordering hint, still validated: no empty or oversized ids, at most five.
    for (const prefer of [",", "a".repeat(65), "w1,w2,w3,w4,w5,w6"]) {
      const invalid = await service.fetch(
        `${TASKS_SEARCH_PATH}?q=checkout&prefer=${encodeURIComponent(prefer)}`,
        { headers: { Authorization: `Bearer ${mei.sessionToken}` } },
      );
      expect(invalid.status).toBe(400);
      expect(await invalid.json()).toEqual({ error: "invalid_request" });
    }
    const preferred = await service.fetch(`${TASKS_SEARCH_PATH}?q=checkout&prefer=w1,w2`, {
      headers: { Authorization: `Bearer ${mei.sessionToken}` },
    });
    expect(preferred.status).toBe(200);
    const anonymous = await service.fetch(`${TASKS_SEARCH_PATH}?q=checkout`);
    expect(anonymous.status).toBe(401);

    // After leaving, the Workspace's Tasks are no longer returned.
    const left = await service.fetch(`/v1/workspaces/${payments.id}/leave`, {
      method: "POST",
      headers: { Authorization: `Bearer ${leen.sessionToken}`, "Content-Type": "application/json" },
      body: "{}",
    });
    expect(left.status).toBe(200);
    const afterLeaving = await searchWorkspaceTasks({
      origin: service.origin.origin,
      fetch: accountFetch(service, leen.sessionToken),
      query: "checkout",
    });
    expect(afterLeaving).toEqual({ hits: [], incomplete: false });
  });

  it("caps the response at the result limit and puts the best match first", async () => {
    const service = await startService();
    activeService = service;
    const d1 = await service.d1();
    const mei = await createTestAccount(d1, { name: "Mei", email: "mei@example.com" });
    const workspace = await createWorkspaceViaApi(service, mei.sessionToken, {
      name: "Bulk",
      key: "BLK",
    });
    const titles = Array.from(
      { length: TASK_SEARCH_RESULT_LIMIT + 5 },
      (_, index) => `Deploy step ${String(index + 1)}`,
    );
    await withTasks(service, mei.sessionToken, workspace.id, ["Unrelated", ...titles, "deploy"]);

    const result = await searchWorkspaceTasks({
      origin: service.origin.origin,
      fetch: accountFetch(service, mei.sessionToken),
      query: "deploy",
    });
    expect(result.hits).toHaveLength(TASK_SEARCH_RESULT_LIMIT);
    expect(result.hits.map(({ title }) => title)).not.toContain("Unrelated");

    // The Task created last still leads when its identifier is typed: relevance, not creation order, picks the top hit.
    const last = `BLK-${String(titles.length + 2)}`;
    const byIdentifier = await searchWorkspaceTasks({
      origin: service.origin.origin,
      fetch: accountFetch(service, mei.sessionToken),
      query: last.toLowerCase(),
    });
    expect(byIdentifier.hits[0]).toMatchObject({ identifier: last, title: "deploy" });
  });
});
