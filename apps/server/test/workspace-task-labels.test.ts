import "fake-indexeddb/auto";
import {
  TASK_SYNC_COLLECTIONS,
  createTaskOptimistically,
  createTaskLabelOptimistically,
  editTaskLabelGroupsOptimistically,
  updateTaskOptimistically,
  undoTaskLabelsOptimistically,
  taskLabelsCollectionDescriptor,
  listTaskEvents,
  tasksCollectionDescriptor,
} from "@sigo/tasks/client";
import { CREATE_MANY_TASKS_MUTATION } from "@sigo/tasks/contract";
import {
  createWorkspaceHttpClient,
  openWorkspaceSyncSession,
  type WorkspaceSyncSession,
} from "@sigo/workspaces/client";
import { IDBFactory } from "fake-indexeddb";
import { expect, it } from "vitest";

import { createTestAccount } from "./accounts.ts";
import { startService } from "./service.ts";
import { createControllableMiniflareNetwork } from "./workspace-sync-test-network.ts";
import {
  accountFetch,
  createWorkspaceViaApi,
  joinMemberViaInviteLink,
} from "./workspace-tasks-helpers.ts";

function createLabel(session: WorkspaceSyncSession, id: string, name: string, taskId?: string) {
  return createTaskLabelOptimistically(session, { id, name, taskId, mutationId: "create-" + id })
    .confirmed;
}

function updateLabels(
  session: WorkspaceSyncSession,
  mutationId: string,
  id: string,
  patch: { addLabelIds?: string[]; removeLabelIds?: string[] },
) {
  return updateTaskOptimistically(session, { mutationId, id, ...patch }).confirmed;
}

it("converges offline labels and keeps concurrent Task additions, alias removals, and Activity names", async () => {
  const service = await startService();
  const sessions: WorkspaceSyncSession[] = [];
  try {
    const d1 = await service.d1();
    const owner = await createTestAccount(d1, { name: "Mei", email: "label-owner@example.com" });
    const member = await createTestAccount(d1, { name: "Leen", email: "label-member@example.com" });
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
    const task = await createTaskOptimistically(a.session, { title: "Verify payments" }).confirmed;
    const other = await createTaskOptimistically(a.session, { title: "Verify refunds" }).confirmed;
    const read = (session: WorkspaceSyncSession, id: string) =>
      session.getCollection(tasksCollectionDescriptor).get(id);
    await expect.poll(() => read(b.session, other.id)).toBeDefined();
    expect(read(a.session, task.id)).toMatchObject({ labelIds: [] });

    await createLabel(a.session, "checkout", "Checkout");
    const received: (readonly string[])[] = [];
    const stopObserving = b.session.getCollection(tasksCollectionDescriptor).subscribe(() => {
      const added = read(b.session, "with-checkout");
      if (added) received.push(added.labelIds);
    });
    try {
      const created = createTaskOptimistically(a.session, {
        id: "with-checkout",
        title: "Exercise checkout",
        labelIds: ["checkout"],
      });
      expect(read(a.session, "with-checkout")?.labelIds).toEqual(["checkout"]);
      await created.confirmed;
      await expect.poll(() => received[0]).toEqual(["checkout"]);
      expect(received).not.toContainEqual([]);
    } finally {
      stopObserving();
    }
    const child = await createTaskOptimistically(a.session, {
      title: "Exercise the child",
      parentTaskId: "with-checkout",
    }).confirmed;
    expect(child.labelIds).toEqual([]);
    await expect(
      a.session.mutate({
        mutationId: "reject-batch-with-labels",
        type: CREATE_MANY_TASKS_MUTATION,
        payload: {
          tasks: [{ id: "batch-with-labels", title: "Rejected", labelIds: ["checkout"] }],
        },
      }),
    ).rejects.toMatchObject({ code: "INVALID_MUTATION" });
    expect(read(b.session, "batch-with-labels")).toBeUndefined();
    a.network.setOnline(false);
    b.network.setOnline(false);
    await expect
      .poll(() => [a.session.getStatus(), b.session.getStatus()])
      .toEqual(["disconnected", "disconnected"]);
    const first = createLabel(a.session, "bug", "Bug", task.id);
    const duplicate = createLabel(b.session, "bug-alias", "ＢＵＧ", other.id);
    const aliasWrite = updateLabels(b.session, "queued-alias", task.id, {
      addLabelIds: ["bug-alias"],
    });
    const checkoutWrite = updateLabels(a.session, "queued-checkout", task.id, {
      addLabelIds: ["checkout"],
    });
    expect(read(a.session, task.id)?.labelIds).toEqual(["bug", "checkout"]);
    expect(read(b.session, other.id)?.labelIds).toEqual(["bug-alias"]);
    const writes = Promise.all([first, duplicate, aliasWrite, checkoutWrite]);
    a.network.setOnline(true);
    a.session.reconnect();
    await first;
    b.network.setOnline(true);
    b.session.reconnect();
    const [firstAck, duplicateAck] = await writes;
    expect(firstAck).toMatchObject({ id: "bug", name: "Bug" });
    expect(duplicateAck).toMatchObject({ id: "bug", name: "Bug" });
    await expect.poll(() => read(b.session, task.id)?.labelIds).toEqual(["bug", "checkout"]);
    expect(read(b.session, other.id)?.labelIds).toEqual(["bug"]);

    await updateLabels(a.session, "remove-via-alias", task.id, { removeLabelIds: ["bug-alias"] });
    await updateLabels(a.session, "remove-via-target", other.id, { removeLabelIds: ["bug"] });
    await expect
      .poll(() => read(b.session, task.id)?.labelIds, { timeout: 1_000 })
      .toEqual(["checkout"]);
    await expect.poll(() => read(b.session, other.id)?.labelIds).toEqual([]);
    expect(read(b.session, task.id)?.updatedAt).toBeGreaterThan(task.updatedAt);
    const events = await listTaskEvents(a.session, task.id);
    expect(
      events.filter(({ kind }) => kind === "labels_changed").map(({ payload }) => payload),
    ).toEqual(
      expect.arrayContaining([
        { addedLabels: [{ id: "bug", name: "Bug" }], removedLabels: [] },
        { addedLabels: [{ id: "checkout", name: "Checkout" }], removedLabels: [] },
        { addedLabels: [], removedLabels: [{ id: "bug", name: "Bug" }] },
      ]),
    );

    a.network.setOnline(false);
    await expect.poll(() => a.session.getStatus()).toBe("disconnected");
    const labelOperationId = "offline-picker";
    const create = createTaskLabelOptimistically(a.session, {
      id: "offline-label",
      name: "Offline label",
      taskId: task.id,
      labelOperationId,
      mutationId: "offline-create",
    }).confirmed;
    const remove = updateTaskOptimistically(a.session, {
      id: task.id,
      removeLabelIds: ["checkout"],
      labelOperationId,
      mutationId: "offline-remove",
    }).confirmed;
    const undo = undoTaskLabelsOptimistically(a.session, {
      operationId: labelOperationId,
      mutationId: "offline-undo",
      changes: [{ id: task.id, added: ["offline-label"], removed: ["checkout"] }],
    });
    const settled = Promise.allSettled([create, remove, undo]);
    expect(read(a.session, task.id)?.labelIds).toEqual(["checkout"]);
    await expect.poll(() => a.session.getPendingCount()).toBe(3);
    a.network.dropNextAck("offline-create");
    a.network.dropNextAck("offline-undo");
    a.network.setOnline(true);
    a.session.reconnect();
    await expect
      .poll(() => [a.network.sentMutationCounts.get("offline-create"), a.session.getStatus()])
      .toEqual([1, "disconnected"]);
    a.session.reconnect();
    await expect
      .poll(() => [a.network.sentMutationCounts.get("offline-undo"), a.session.getStatus()])
      .toEqual([1, "disconnected"]);
    a.session.reconnect();
    expect((await settled).map(({ status }) => status)).toEqual([
      "fulfilled",
      "fulfilled",
      "fulfilled",
    ]);
    expect(a.network.sentMutationCounts.get("offline-create")).toBe(2);
    expect(a.network.sentMutationCounts.get("offline-remove")).toBe(1);
    expect(a.network.sentMutationCounts.get("offline-undo")).toBe(2);
    await expect.poll(() => read(b.session, task.id)?.labelIds).toEqual(["checkout"]);
    expect(a.session.getCollection(taskLabelsCollectionDescriptor).get("offline-label")?.name).toBe(
      "Offline label",
    );
    const addedOffline = (await listTaskEvents(a.session, task.id)).filter(
      ({ kind, payload }) =>
        kind === "labels_changed" && JSON.stringify(payload).includes("offline-label"),
    );
    expect(addedOffline).toHaveLength(2);

    b.network.setOnline(false);
    await expect.poll(() => b.session.getStatus()).toBe("disconnected");
    const rejected = updateLabels(b.session, "demoted-label", task.id, { addLabelIds: ["bug"] });
    const outcome = rejected.catch((error: unknown) => error);
    expect(read(b.session, task.id)?.labelIds).toEqual(["checkout", "bug"]);

    const demotion = await service.fetch(
      "/v1/workspaces/" + workspace.id + "/members/" + member.accountId + "/role",
      {
        method: "PUT",
        headers: {
          Authorization: "Bearer " + owner.sessionToken,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ role: "guest" }),
      },
    );
    expect(demotion.status).toBe(200);
    b.network.setOnline(true);
    b.session.reconnect();
    expect(await outcome).toMatchObject({
      code: "GUEST_READ_ONLY",
      message: expect.stringContaining("Guests"),
    });
    expect(read(b.session, task.id)?.labelIds).toEqual(["checkout"]);
    expect(b.session.getPendingCount()).toBe(0);
    await expect(createLabel(b.session, "guest-label", "Guest label")).rejects.toMatchObject({
      code: "GUEST_READ_ONLY",
    });
  } finally {
    for (const session of sessions) session.close();
    await service.dispose();
  }
});

it("enforces label name, description, Workspace and Task limits with displayable reasons", async () => {
  const service = await startService();
  let session: WorkspaceSyncSession | undefined;
  try {
    const owner = await createTestAccount(await service.d1(), {
      name: "Owner",
      email: "limit-owner@example.com",
    });
    const workspace = await createWorkspaceViaApi(service, owner.sessionToken, {
      name: "Labels",
      key: "LAB",
    });
    const network = createControllableMiniflareNetwork(service);
    session = openWorkspaceSyncSession({
      workspaceId: workspace.id,
      serviceOrigin: service.origin.origin,
      getToken: () => owner.sessionToken,
      collections: TASK_SYNC_COLLECTIONS,
      indexedDB: null,
      broadcastChannel: null,
      connectWebSocket: network.connectWebSocket,
      fetch: network.fetch,
    });
    await session.ready;
    const current = session;
    function write(id: string, name: string, description?: string) {
      return current.mutate({
        mutationId: "limit-test-" + id,
        type: "taskLabels.create",
        payload: { id, name, ...(description !== undefined && { description }) },
      });
    }
    await expect(write("long-name", "x".repeat(51))).rejects.toMatchObject({
      message: "A label name can have up to 50 characters.",
    });
    await expect(write("long-description", "Valid label", "x".repeat(256))).rejects.toMatchObject({
      message: "A label description can have up to 255 characters.",
    });
    const { result: first } = await write("label-0", "😀".repeat(50), "😀".repeat(255));
    expect(first).toMatchObject({ label: { color: "label-gray" } });
    const { result: second } = await write("label-1", "Label 1");
    expect(second).toMatchObject({ label: { color: "label-red" } });
    for (let index = 2; index < 500; index++) {
      await write("label-" + String(index), "Label " + String(index));
    }
    await expect(write("overflow", "Another label")).rejects.toMatchObject({
      message: "This Workspace has 500 labels, the most it can have. Merge or delete some first.",
    });
    expect((await write("duplicate-at-capacity", "label 1")).result).toMatchObject({
      label: { id: "label-1" },
    });

    const task = await createTaskOptimistically(current, { title: "Verify label limits" })
      .confirmed;
    const labelIds = Array.from({ length: 20 }, (_, index) => "label-" + String(index));
    await updateLabels(current, "twenty-labels", task.id, { addLabelIds: labelIds });
    await expect(
      updateLabels(current, "too-many-labels", task.id, {
        addLabelIds: ["label-20"],
      }),
    ).rejects.toMatchObject({ message: "A Task can have up to 20 labels." });
    await expect(
      current.mutateOverHttp({
        mutationId: "replace-labels",
        type: "tasks.update",
        payload: { id: task.id, labelIds: [] },
      }),
    ).rejects.toMatchObject({ message: "Invalid update task input." });
    expect(current.getCollection(tasksCollectionDescriptor).get(task.id)?.labelIds).toHaveLength(
      20,
    );
  } finally {
    session?.close();
    await service.dispose();
  }
}, 60_000);

it("searches unopened Workspace labels, with alias-aware open counts and current membership", async () => {
  const service = await startService();
  const sessions: WorkspaceSyncSession[] = [];
  try {
    const d1 = await service.d1();
    const owner = await createTestAccount(d1, {
      name: "Mei",
      email: "label-search-owner@example.com",
    });
    const guest = await createTestAccount(d1, {
      name: "Leen",
      email: "label-search-reader@example.com",
    });
    const payments = await createWorkspaceViaApi(service, owner.sessionToken, {
      name: "Payments",
      key: "PAY",
    });
    const ops = await createWorkspaceViaApi(service, owner.sessionToken, {
      name: "Ops",
      key: "OPS",
    });
    await joinMemberViaInviteLink(service, owner.sessionToken, guest.sessionToken, payments.id);
    for (const workspace of [payments, ops]) {
      const network = createControllableMiniflareNetwork(service);
      const session = openWorkspaceSyncSession({
        workspaceId: workspace.id,
        serviceOrigin: service.origin.origin,
        getToken: () => owner.sessionToken,
        collections: TASK_SYNC_COLLECTIONS,
        indexedDB: new IDBFactory(),
        broadcastChannel: null,
        autoReconnect: false,
        connectWebSocket: network.connectWebSocket,
        fetch: network.fetch,
      });
      sessions.push(session);
      await session.ready;
      await createLabel(session, "bug", "Bug");
      await editTaskLabelGroupsOptimistically(
        session,
        {
          kind: "create",
          id: "type",
          name: "Type",
          selection: "one",
        },
        owner.accountId,
      );
      await editTaskLabelGroupsOptimistically(
        session,
        {
          kind: "move",
          labelId: "bug",
          groupId: "type",
        },
        owner.accountId,
      );
      await createLabel(session, "bug-alias", "ＢＵＧ");
      await createLabel(session, "bugs", "Bugs");
      await createTaskOptimistically(session, { title: "Open fix", labelIds: ["bug", "bug-alias"] })
        .confirmed;
      await createTaskOptimistically(session, {
        title: "Closed fix",
        statusId: "status_accepted",
        labelIds: ["bug"],
      }).confirmed;
    }
    const endpoint = new URL("/v1/workspaces/tasks/labels/search?q=Bug", service.origin);
    const request = () => accountFetch(service, guest.sessionToken)(new Request(endpoint));
    const response = await request();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      hits: [
        expect.objectContaining({
          workspaceId: payments.id,
          workspaceName: "Payments",
          labelId: "bug",
          name: "Bug",
          groupName: "Type",
          openCount: 1,
        }),
        expect.objectContaining({
          workspaceId: payments.id,
          labelId: "bugs",
          name: "Bugs",
          openCount: 0,
        }),
      ],
    });
    const groupEndpoint = new URL("/v1/workspaces/tasks/labels/search?q=Type", service.origin);
    expect(
      await (await accountFetch(service, guest.sessionToken)(new Request(groupEndpoint))).json(),
    ).toEqual({
      hits: [
        expect.objectContaining({
          workspaceId: payments.id,
          labelId: "bug",
          groupName: "Type",
          openCount: 1,
        }),
      ],
    });
    const left = await service.fetch(`/v1/workspaces/${payments.id}/leave`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${guest.sessionToken}`,
        "Content-Type": "application/json",
      },
      body: "{}",
    });
    expect(left.status).toBe(200);
    expect(await (await request()).json()).toEqual({ hits: [] });
  } finally {
    for (const session of sessions) session.close();
    await service.dispose();
  }
});

it("replays an offline source reference onto the target and keeps it there after merge Undo", async () => {
  const service = await startService();
  let session: WorkspaceSyncSession | undefined;
  try {
    const account = await createTestAccount(await service.d1(), {
      name: "Mei",
      email: "merge-replay@example.com",
    });
    const workspace = await createWorkspaceViaApi(service, account.sessionToken, {
      name: "Replay",
      key: "RPL",
    });
    const connection = {
      workspaceId: workspace.id,
      serviceOrigin: service.origin.origin,
      getToken: () => account.sessionToken,
    };
    const direct = createWorkspaceHttpClient({
      ...connection,
      fetch: createControllableMiniflareNetwork(service).fetch,
    });
    const network = createControllableMiniflareNetwork(service);
    session = openWorkspaceSyncSession({
      ...connection,
      collections: TASK_SYNC_COLLECTIONS,
      indexedDB: new IDBFactory(),
      broadcastChannel: null,
      autoReconnect: false,
      connectWebSocket: network.connectWebSocket,
      fetch: network.fetch,
    });
    await session.ready;
    await createLabel(session, "bugs", "Bugs");
    await createLabel(session, "bug", "Bug");
    const task = await createTaskOptimistically(session, { title: "Replay this label" }).confirmed;
    const tasks = session.getCollection(tasksCollectionDescriptor);
    network.setOnline(false);
    const replica = session;
    await expect.poll(() => replica.getStatus()).toBe("disconnected");
    const replay = updateLabels(session, "offline-label-add", task.id, { addLabelIds: ["bugs"] });
    expect(tasks.get(task.id)?.labelIds).toEqual(["bugs"]);
    await direct.mutate({
      type: "taskLabels.merge",
      mutationId: "merge-before-replay",
      payload: { sourceId: "bugs", targetId: "bug" },
    });
    network.setOnline(true);
    session.reconnect();
    expect((await replay).labelIds).toEqual(["bug"]);
    await direct.mutate({
      type: "taskLabels.undoMerge",
      mutationId: "undo-after-replay",
      payload: { sourceId: "bugs", operationId: "merge-before-replay" },
    });
    const labels = session.getCollection(taskLabelsCollectionDescriptor);
    await expect.poll(() => labels.get("bugs")?.mergedIntoId).toBe(null);
    expect(tasks.get(task.id)?.labelIds).toEqual(["bug"]);
  } finally {
    session?.close();
    await service.dispose();
  }
});

it("acknowledges the deleting Member when a persisted label add replays after reopening", async () => {
  const service = await startService();
  const sessions: WorkspaceSyncSession[] = [];
  try {
    const d1 = await service.d1();
    const owner = await createTestAccount(d1, { name: "Mei", email: "label-delete@example.com" });
    const member = await createTestAccount(d1, { name: "Leen", email: "label-replay@example.com" });
    const workspace = await createWorkspaceViaApi(service, owner.sessionToken, {
      name: "Payments",
      key: "PAY",
    });
    await joinMemberViaInviteLink(service, owner.sessionToken, member.sessionToken, workspace.id);
    const acknowledgements: unknown[] = [];
    function open(token: string, indexedDB = new IDBFactory()) {
      const network = createControllableMiniflareNetwork(service);
      const session = openWorkspaceSyncSession({
        workspaceId: workspace.id,
        serviceOrigin: service.origin.origin,
        getToken: () => token,
        collections: TASK_SYNC_COLLECTIONS,
        indexedDB,
        broadcastChannel: null,
        autoReconnect: false,
        connectWebSocket: network.connectWebSocket,
        fetch: network.fetch,
        onMutationAcknowledged: (type, ack) => {
          if (type === "tasks.update") acknowledgements.push(ack.result);
        },
      });
      sessions.push(session);
      return { session, network };
    }
    const replica = new IDBFactory();
    const a = open(owner.sessionToken);
    const b = open(member.sessionToken, replica);
    await Promise.all([a.session.ready, b.session.ready]);
    await createLabel(a.session, "triage", "Triage");
    const task = await createTaskOptimistically(a.session, { title: "Original title" }).confirmed;
    await expect
      .poll(() => b.session.getCollection(tasksCollectionDescriptor).get(task.id))
      .toBeDefined();
    b.network.setOnline(false);
    await expect.poll(() => b.session.getStatus()).toBe("disconnected");
    const queued = updateTaskOptimistically(b.session, {
      id: task.id,
      title: "Saved offline title",
      addLabelIds: ["triage"],
    });
    void queued.confirmed.catch(() => undefined);
    await expect.poll(() => b.session.getPendingCount()).toBe(1);
    b.session.close();

    await a.session.mutate({
      type: "taskLabels.delete",
      mutationId: "delete-triage",
      payload: { id: "triage" },
    });
    const reopened = open(member.sessionToken, replica);
    await reopened.session.ready;
    await expect
      .poll(() => acknowledgements)
      .toEqual([
        expect.objectContaining({
          skippedLabels: [
            expect.objectContaining({
              labelName: "Triage",
              taskIdentifier: task.identifier,
              deletedByName: "Mei",
            }),
          ],
        }),
      ]);
    await expect
      .poll(() => a.session.getCollection(tasksCollectionDescriptor).get(task.id))
      .toMatchObject({
        title: "Saved offline title",
        labelIds: [],
      });
  } finally {
    sessions.forEach((session) => session.close());
    await service.dispose();
  }
});
