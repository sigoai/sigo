import "fake-indexeddb/auto";
import {
  TASK_SYNC_COLLECTIONS,
  createTaskOptimistically,
  createTaskStatusOptimistically,
  moveTaskStatusRoleOptimistically,
  taskStatusesCollectionDescriptor,
  tasksCollectionDescriptor,
  undoTaskStatusOptimistically,
  undoTaskStatusRoleMoveOptimistically,
  updateTaskStatusOptimistically,
} from "@sigo/tasks/client";
import {
  findTaskStatusByRole,
  isCanonicalTaskStatus,
  resolveTaskStatus,
} from "@sigo/tasks/contract";
import { openWorkspaceSyncSession, type WorkspaceSyncSession } from "@sigo/workspaces/client";
import { IDBFactory } from "fake-indexeddb";
import { expect, it } from "vitest";

import { createTestAccount } from "./accounts.ts";
import { startService } from "./service.ts";
import { createControllableMiniflareNetwork } from "./workspace-sync-test-network.ts";
import { createWorkspaceViaApi, joinMemberViaInviteLink } from "./workspace-tasks-helpers.ts";

it("converges offline status creates, merges same-name creates, and undoes edits across clients", async () => {
  const service = await startService();
  const sessions: WorkspaceSyncSession[] = [];
  try {
    const d1 = await service.d1();
    const owner = await createTestAccount(d1, { name: "Mei", email: "status-owner@example.com" });
    const member = await createTestAccount(d1, {
      name: "Leen",
      email: "status-member@example.com",
    });
    const workspace = await createWorkspaceViaApi(service, owner.sessionToken, {
      name: "Payments",
      key: "PAY",
    });
    await joinMemberViaInviteLink(service, owner.sessionToken, member.sessionToken, workspace.id);

    function open(token: string) {
      const network = createControllableMiniflareNetwork(service);
      const session = openWorkspaceSyncSession({
        workspaceId: workspace.id,
        serviceOrigin: service.origin.origin,
        getToken: () => token,
        collections: TASK_SYNC_COLLECTIONS,
        indexedDB: new IDBFactory(),
        broadcastChannel: null,
        autoReconnect: false,
        connectWebSocket: network.connectWebSocket,
        fetch: network.fetch,
      });
      sessions.push(session);
      return { session, network };
    }
    const a = open(owner.sessionToken);
    const b = open(member.sessionToken);
    await Promise.all([a.session.ready, b.session.ready]);
    const statuses = (session: WorkspaceSyncSession) =>
      session.getCollection(taskStatusesCollectionDescriptor);

    await expect.poll(() => a.session.getStatus()).toBe("synced");
    b.network.setOnline(false);
    await expect.poll(() => b.session.getStatus()).toBe("disconnected");
    const offlineCreate = createTaskStatusOptimistically(b.session, {
      id: "staging",
      name: "Staging",
      category: "started",
      color: "label-violet",
      mutationId: "offline-status-create",
    });
    expect(statuses(b.session).get("staging")).toMatchObject({
      id: "staging",
      name: "Staging",
      color: "label-violet",
    });
    await expect.poll(() => b.session.getPendingCount()).toBeGreaterThan(0);

    const ownerCreate = createTaskStatusOptimistically(a.session, {
      id: "staging-owner",
      name: "STAGING",
      category: "started",
      mutationId: "owner-status-create",
    });
    await expect(ownerCreate.confirmed).resolves.toMatchObject({
      id: "staging-owner",
      name: "STAGING",
      color: "label-orange",
    });
    await expect.poll(() => statuses(a.session).get("staging-owner")?.name).toBe("STAGING");

    b.network.setOnline(true);
    b.session.reconnect();
    await expect(offlineCreate.confirmed).resolves.toMatchObject({
      id: "staging-owner",
      name: "STAGING",
    });
    await expect.poll(() => statuses(b.session).get("staging-owner")?.name).toBe("STAGING");
    await expect.poll(() => statuses(a.session).get("staging")?.mergedIntoId).toBe("staging-owner");
    await expect.poll(() => statuses(b.session).get("staging")?.mergedIntoId).toBe("staging-owner");
    const byId = new Map(
      statuses(b.session)
        .list()
        .map((status) => [status.id, status]),
    );
    expect(resolveTaskStatus("staging", byId)?.id).toBe("staging-owner");
    expect(
      [...byId.values()].filter(
        (status) => status.nameKey === "staging" && isCanonicalTaskStatus(status),
      ),
    ).toHaveLength(1);

    const update = updateTaskStatusOptimistically(
      b.session,
      { id: "staging-owner", name: "Staging QA", description: "Checked before release." },
      member.accountId,
    );
    expect(statuses(b.session).get("staging-owner")?.name).toBe("Staging QA");
    await update.confirmed;
    await expect.poll(() => statuses(a.session).get("staging-owner")?.name).toBe("Staging QA");
    await undoTaskStatusOptimistically(b.session, {
      operationId: update.mutationId,
      ...(update.before && { restore: [update.before] }),
    });
    await expect.poll(() => statuses(a.session).get("staging-owner")?.name).toBe("STAGING");
    expect(statuses(b.session).get("staging-owner")).toMatchObject({
      name: "STAGING",
      description: "",
      color: "label-orange",
    });
  } finally {
    for (const session of sessions) session.close();
    await service.dispose();
  }
});

it("moves and undoes a status role offline, with new Tasks following the optimistic holder", async () => {
  const service = await startService();
  const sessions: WorkspaceSyncSession[] = [];
  try {
    const d1 = await service.d1();
    const owner = await createTestAccount(d1, { name: "Mei", email: "role-owner@example.com" });
    const member = await createTestAccount(d1, {
      name: "Leen",
      email: "role-member@example.com",
    });
    const workspace = await createWorkspaceViaApi(service, owner.sessionToken, {
      name: "Payments",
      key: "PAY",
    });
    await joinMemberViaInviteLink(service, owner.sessionToken, member.sessionToken, workspace.id);

    function open(token: string) {
      const network = createControllableMiniflareNetwork(service);
      const session = openWorkspaceSyncSession({
        workspaceId: workspace.id,
        serviceOrigin: service.origin.origin,
        getToken: () => token,
        collections: TASK_SYNC_COLLECTIONS,
        indexedDB: new IDBFactory(),
        broadcastChannel: null,
        autoReconnect: false,
        connectWebSocket: network.connectWebSocket,
        fetch: network.fetch,
      });
      sessions.push(session);
      return { session, network };
    }
    const a = open(owner.sessionToken);
    const b = open(member.sessionToken);
    await Promise.all([a.session.ready, b.session.ready]);
    await expect.poll(() => a.session.getStatus()).toBe("synced");
    await expect.poll(() => b.session.getStatus()).toBe("synced");

    const statuses = (session: WorkspaceSyncSession) =>
      session.getCollection(taskStatusesCollectionDescriptor);
    const tasks = (session: WorkspaceSyncSession) =>
      session.getCollection(tasksCollectionDescriptor);

    b.network.setOnline(false);
    await expect.poll(() => b.session.getStatus()).toBe("disconnected");
    const move = moveTaskStatusRoleOptimistically(
      b.session,
      { role: "new_task", statusId: "status_backlog", mutationId: "offline-role-move" },
      member.accountId,
    );
    expect(statuses(b.session).get("status_planned")?.roles).toEqual([]);
    expect(statuses(b.session).get("status_backlog")?.roles).toEqual(["new_task"]);
    expect(findTaskStatusByRole(statuses(b.session).list(), "new_task")?.id).toBe("status_backlog");
    const created = createTaskOptimistically(b.session, {
      title: "Offline role task",
      mutationId: "offline-role-task",
    });
    expect(tasks(b.session).get(created.id)?.statusId).toBe("status_backlog");
    await expect.poll(() => b.session.getPendingCount()).toBeGreaterThan(0);

    b.network.setOnline(true);
    b.session.reconnect();
    await expect(move.confirmed).resolves.toMatchObject({
      role: "new_task",
      statusId: "status_backlog",
    });
    await expect(created.confirmed).resolves.toMatchObject({ statusId: "status_backlog" });
    await expect.poll(() => statuses(a.session).get("status_planned")?.roles).toEqual([]);
    await expect.poll(() => statuses(a.session).get("status_backlog")?.roles).toEqual(["new_task"]);
    await expect.poll(() => tasks(a.session).get(created.id)?.statusId).toBe("status_backlog");

    b.network.setOnline(false);
    await expect.poll(() => b.session.getStatus()).toBe("disconnected");
    const undone = undoTaskStatusRoleMoveOptimistically(b.session, {
      operationId: move.mutationId,
      restore: move.before,
    });
    expect(statuses(b.session).get("status_planned")?.roles).toEqual(["new_task"]);
    expect(statuses(b.session).get("status_backlog")?.roles).toEqual([]);
    b.network.setOnline(true);
    b.session.reconnect();
    await expect(undone).resolves.toMatchObject({
      role: "new_task",
      statusId: "status_planned",
    });
    await expect.poll(() => statuses(a.session).get("status_planned")?.roles).toEqual(["new_task"]);
    await expect.poll(() => statuses(a.session).get("status_backlog")?.roles).toEqual([]);
    expect(statuses(b.session).get("status_planned")?.roles).toEqual(["new_task"]);
    expect(statuses(b.session).get("status_backlog")?.roles).toEqual([]);
  } finally {
    for (const session of sessions) session.close();
    await service.dispose();
  }
});
