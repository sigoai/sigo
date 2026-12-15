// Seam 1: built sigo-server + real Durable Object SQLite (WorkspaceStore) + real D1 in Miniflare,
// testing offline outbox replay, retry deduplication, optimistic rollback, restart persistence,
// streamed snapshot progress, multi-tab coordination, and removed-member IndexedDB purge.
import "fake-indexeddb/auto";
import { once } from "node:events";

import {
  createTaskOptimistically,
  deleteTaskOptimistically,
  moveTasksOptimistically,
  tasksCollectionDescriptor,
  taskStatusesCollectionDescriptor,
  updateTaskOptimistically,
} from "@sigo/tasks/client";
import {
  createIndexedDbWorkspaceStorage,
  openWorkspaceSyncSession,
  workspaceSyncDbName,
  type WorkspaceSyncSession,
  type WorkspaceMutationRejection,
  type WorkspaceSyncConnectWebSocket,
  type WorkspaceSyncProgress,
  type WorkspaceSyncWebSocket,
} from "@sigo/workspaces/client";
import { workspaceSchema } from "@sigo/workspaces/contract";
import { IDBFactory } from "fake-indexeddb";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";

import { createTestAccount } from "./accounts.ts";
import { startService, type TestService } from "./service.ts";
import { verifyOfflineSubtreeReplay } from "./workspace-task-offline-subtree.ts";

let activeService: TestService | undefined;

afterEach(async () => {
  await activeService?.dispose();
  activeService = undefined;
});

interface NetworkController {
  readonly connectWebSocket: WorkspaceSyncConnectWebSocket;
  readonly fetch: typeof globalThis.fetch;
  readonly sentMutationCounts: Map<string, number>;
  setOnline(online: boolean): void;
  dropNextAck(): void;
}

function createControllableMiniflareNetwork(service: TestService): NetworkController {
  let online = true;
  let dropNextMutationAck = false;
  const openSockets = new Set<() => void>();
  const sentMutationCounts = new Map<string, number>();

  const connectWebSocket: WorkspaceSyncConnectWebSocket = async (wsUrl, protocols, headers) => {
    if (!online) {
      throw new Error("Network offline");
    }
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
    let dropIncomingAck = false;
    const closeListeners = new Set<(event: unknown) => void>();

    const fireLocalClose = (code: number, reason: string) => {
      const event = { code, reason };
      const snapshot = Array.from(closeListeners);
      for (const fn of snapshot) fn(event);
    };

    const closeLocal = () => {
      if (!open) return;
      open = false;
      openSockets.delete(closeLocal);
      try {
        raw.close(4000, "offline");
      } catch {
        // Ignore if already closing.
      }
      queueMicrotask(() => fireLocalClose(4000, "offline"));
    };
    openSockets.add(closeLocal);
    raw.addEventListener("close", (event) => {
      if (!open) return;
      open = false;
      openSockets.delete(closeLocal);
      const snapshot = Array.from(closeListeners);
      for (const fn of snapshot) fn(event);
    });

    const addEventListener: WorkspaceSyncWebSocket["addEventListener"] = (
      type,
      listener,
      listenerOptions,
    ) => {
      if (!listener) return;
      const invoke = (event: unknown) => {
        if (type === "message" && dropIncomingAck) {
          const data =
            typeof event === "object" && event !== null ? Reflect.get(event, "data") : "";
          if (typeof data === "string" && data.includes('"deduplicated"')) {
            // Drop the first ack frame after the server committed, then close the socket so client retries.
            dropIncomingAck = false;
            closeLocal();
            return;
          }
        }
        if (typeof listener === "function") Reflect.apply(listener, null, [event]);
        else Reflect.apply(listener.handleEvent, listener, [event]);
      };
      if (type === "message") {
        raw.addEventListener("message", invoke, listenerOptions);
      } else if (type === "close") {
        closeListeners.add(invoke);
      } else if (type === "error") {
        raw.addEventListener("error", invoke, listenerOptions);
      }
    };

    return {
      get readyState() {
        return open ? 1 : 3;
      },
      send(data) {
        if (typeof data === "string") {
          const match = /"mutationId"\s*:\s*"([^"]+)"/.exec(data);
          const mutId = match?.[1];
          if (mutId) {
            sentMutationCounts.set(mutId, (sentMutationCounts.get(mutId) ?? 0) + 1);
            if (dropNextMutationAck) {
              dropNextMutationAck = false;
              dropIncomingAck = true;
            }
          }
          raw.send(data);
        } else if (data instanceof ArrayBuffer) {
          raw.send(data);
        } else if (ArrayBuffer.isView(data)) {
          const copy = new Uint8Array(data.byteLength);
          copy.set(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
          raw.send(copy);
        }
      },
      close(code, reason) {
        open = false;
        openSockets.delete(closeLocal);
        raw.close(code, reason);
      },
      addEventListener,
      removeEventListener() {
        // Test adapter relies on socket close to release listeners.
      },
    };
  };

  const fetchImpl: typeof globalThis.fetch = async (input, init) => {
    if (!online) {
      throw new TypeError("Failed to fetch: offline");
    }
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

  return {
    connectWebSocket,
    fetch: fetchImpl,
    sentMutationCounts,
    setOnline(next: boolean) {
      online = next;
      if (!next) {
        const snapshot = Array.from(openSockets);
        for (const closeFn of snapshot) closeFn();
      }
    },
    dropNextAck() {
      dropNextMutationAck = true;
    },
  };
}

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
    body: JSON.stringify({
      name: input.name,
      key: input.key,
      color: "tile-1",
    }),
  });
  expect(response.status).toBe(201);
  return workspaceSchema.parse(await response.json());
}

async function createInviteLinkToken(
  service: TestService,
  ownerToken: string,
  workspaceId: string,
  role: "member" | "guest" = "member",
): Promise<string> {
  const setLink = await service.fetch(`/v1/workspaces/${workspaceId}/invite-link`, {
    method: "PUT",
    headers: {
      Authorization: `Bearer ${ownerToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ enabled: true, role, expires: "7d" }),
  });
  expect(setLink.status).toBe(200);
  return z.object({ token: z.string() }).parse(await setLink.json()).token;
}

async function joinMemberWithToken(
  service: TestService,
  memberToken: string,
  inviteToken: string,
): Promise<void> {
  const join = await service.fetch("/v1/workspaces/invite-link/join", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${memberToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ token: inviteToken }),
  });
  expect(join.status).toBe(200);
}

async function joinMemberViaInviteLink(
  service: TestService,
  ownerToken: string,
  memberToken: string,
  workspaceId: string,
  role: "member" | "guest" = "member",
) {
  const token = await createInviteLinkToken(service, ownerToken, workspaceId, role);
  await joinMemberWithToken(service, memberToken, token);
}

describe("WorkspaceStore offline sync, persistence, and multi-tab (Seam 1)", () => {
  it("replays offline creations and deletes in FIFO order with lost-ack deduplication, persists across restart, and converges peer clients", async () => {
    const service = await startService();
    activeService = service;
    const d1 = await service.d1();

    const alice = await createTestAccount(d1, { name: "Alice", email: "alice@example.com" });
    const bob = await createTestAccount(d1, { name: "Bob", email: "bob@example.com" });
    const workspace = await createWorkspaceViaApi(service, alice.sessionToken, {
      name: "Payments",
      key: "PAY",
    });
    await joinMemberViaInviteLink(service, alice.sessionToken, bob.sessionToken, workspace.id);

    const netA = createControllableMiniflareNetwork(service);
    const netB = createControllableMiniflareNetwork(service);
    const idbA = new IDBFactory();
    const idbB = new IDBFactory();

    const sessionA = openWorkspaceSyncSession({
      workspaceId: workspace.id,
      serviceOrigin: service.origin.origin,
      getToken: () => alice.sessionToken,
      collections: [tasksCollectionDescriptor],
      indexedDB: idbA,
      broadcastChannel: null,
      reconnectBaseDelayMs: 25,
      connectWebSocket: netA.connectWebSocket,
      fetch: netA.fetch,
    });
    const sessionB = openWorkspaceSyncSession({
      workspaceId: workspace.id,
      serviceOrigin: service.origin.origin,
      getToken: () => bob.sessionToken,
      collections: [tasksCollectionDescriptor],
      indexedDB: idbB,
      broadcastChannel: null,
      connectWebSocket: netB.connectWebSocket,
      fetch: netB.fetch,
    });

    try {
      await Promise.all([sessionA.ready, sessionB.ready]);

      // Alice goes offline and creates Task 1, creates Task 2, then deletes Task 1 (FIFO order matters!).
      netA.setOnline(false);
      await expect.poll(() => sessionA.getStatus()).toBe("disconnected");

      const h1 = createTaskOptimistically(sessionA, {
        title: "Offline temp task",
        mutationId: "mut-offline-1",
      });
      const h2 = createTaskOptimistically(sessionA, {
        title: "Offline kept task",
        mutationId: "mut-offline-2",
      });
      const del1 = deleteTaskOptimistically(sessionA, {
        id: h1.id,
        mutationId: "mut-offline-3",
      });

      expect(sessionA.getCollection(tasksCollectionDescriptor).get(h1.id)).toBeUndefined();
      expect(sessionA.getCollection(tasksCollectionDescriptor).get(h2.id)).toMatchObject({
        title: "Offline kept task",
        number: null,
      });
      await expect.poll(() => sessionA.getPendingCount()).toBe(3);

      // Reconnect with a lost ack on the very first replayed mutation (`mut-offline-1`):
      // server commits PAY-1, socket drops before ack, client retries exact same mutationId -> deduplicated!
      netA.dropNextAck();
      netA.setOnline(true);
      sessionA.reconnect();

      const [t1, t2] = await Promise.all([h1.confirmed, h2.confirmed, del1]);
      expect(t1.identifier).toBe("PAY-1");
      expect(t2.identifier).toBe("PAY-2");
      expect(netA.sentMutationCounts.get("mut-offline-1")).toBe(2);
      await sessionA.waitForOutboxIdle();
      expect(sessionA.getPendingCount()).toBe(0);

      // Peer client B converges to the exact same state (only PAY-2 remains).
      await expect
        .poll(() => sessionB.getCollection(tasksCollectionDescriptor).list())
        .toEqual([
          expect.objectContaining({ id: h2.id, identifier: "PAY-2", title: "Offline kept task" }),
        ]);

      // Close Alice and recreate her client while offline (simulated restart -> reads IndexedDB with zero network).
      sessionA.close();
      netA.setOnline(false);

      const restartedA = openWorkspaceSyncSession({
        workspaceId: workspace.id,
        serviceOrigin: service.origin.origin,
        getToken: () => alice.sessionToken,
        collections: [tasksCollectionDescriptor],
        indexedDB: idbA,
        broadcastChannel: null,
        reconnectBaseDelayMs: 50,
        connectWebSocket: netA.connectWebSocket,
        fetch: netA.fetch,
      });
      try {
        await restartedA.localReady;
        expect(restartedA.getSeq()).toBeGreaterThanOrEqual(3);
        expect(restartedA.getCollection(tasksCollectionDescriptor).get(h2.id)).toMatchObject({
          id: h2.id,
          identifier: "PAY-2",
          title: "Offline kept task",
        });
      } finally {
        restartedA.close();
      }
    } finally {
      sessionA.close();
      sessionB.close();
    }
  });

  it("reverts the second offline move of a cycle and converges concurrent positions", async () => {
    const service = await startService();
    activeService = service;
    const d1 = await service.d1();
    const alice = await createTestAccount(d1, { name: "Alice", email: "alice@example.com" });
    const bob = await createTestAccount(d1, { name: "Bob", email: "bob@example.com" });
    const workspace = await createWorkspaceViaApi(service, alice.sessionToken, {
      name: "Payments",
      key: "PAY",
    });
    await joinMemberViaInviteLink(service, alice.sessionToken, bob.sessionToken, workspace.id);

    const open = (token: string) => {
      const net = createControllableMiniflareNetwork(service);
      const session = openWorkspaceSyncSession({
        workspaceId: workspace.id,
        serviceOrigin: service.origin.origin,
        getToken: () => token,
        collections: [tasksCollectionDescriptor],
        indexedDB: new IDBFactory(),
        broadcastChannel: null,
        connectWebSocket: net.connectWebSocket,
        fetch: net.fetch,
      });
      return { net, session, tasks: session.getCollection(tasksCollectionDescriptor) };
    };
    const a = open(alice.sessionToken);
    const b = open(bob.sessionToken);
    try {
      await Promise.all([a.session.ready, b.session.ready]);
      for (const id of ["first", "second", "third"]) {
        await createTaskOptimistically(a.session, { id, title: id }).confirmed;
      }
      await expect.poll(() => b.tasks.size).toBe(3);

      a.net.setOnline(false);
      b.net.setOnline(false);
      const first = moveTasksOptimistically(a.session, { ids: ["first"], parentTaskId: "second" });
      const second = moveTasksOptimistically(b.session, { ids: ["second"], parentTaskId: "first" });
      const rejected = second.confirmed.catch((error: unknown) => error);
      expect(a.tasks.get("first")?.parentTaskId).toBe("second");
      expect(b.tasks.get("second")?.parentTaskId).toBe("first");
      a.net.setOnline(true);
      a.session.reconnect();
      await first.confirmed;
      b.net.setOnline(true);
      b.session.reconnect();
      expect(await rejected).toEqual(
        expect.objectContaining({
          message: "Task parent would create a cycle.",
        }),
      );
      expect(b.tasks.get("second")).toMatchObject({ parentTaskId: null, sortKey: null });
      expect(b.tasks.get("first")).toMatchObject({
        parentTaskId: "second",
        sortKey: expect.any(String),
      });

      const [left, right] = await Promise.all([
        moveTasksOptimistically(a.session, { ids: ["first"], parentTaskId: "second" }).confirmed,
        moveTasksOptimistically(b.session, { ids: ["first"], parentTaskId: "third" }).confirmed,
      ]);
      const position = (
        task: { parentTaskId: string | null; sortKey: string | null } | undefined,
      ) => ({
        parentTaskId: task?.parentTaskId,
        sortKey: task?.sortKey,
      });
      await expect
        .poll(() => position(a.tasks.get("first")))
        .toEqual(position(b.tasks.get("first")));
      expect([position(left.tasks[0]), position(right.tasks[0])]).toContainEqual(
        position(a.tasks.get("first")),
      );
    } finally {
      a.session.close();
      b.session.close();
    }
  });

  it("refreshes an up-to-date legacy Task cache and converts only lossless queued edits", async () => {
    const service = await startService();
    activeService = service;
    const alice = await createTestAccount(await service.d1(), {
      name: "Alice",
      email: "alice@example.com",
    });
    const workspace = await createWorkspaceViaApi(service, alice.sessionToken, {
      name: "Payments",
      key: "PAY",
    });
    const net = createControllableMiniflareNetwork(service);
    const indexedDB = new IDBFactory();
    const options = {
      workspaceId: workspace.id,
      serviceOrigin: service.origin.origin,
      getToken: () => alice.sessionToken,
      collections: [tasksCollectionDescriptor],
      indexedDB,
      broadcastChannel: null,
      connectWebSocket: net.connectWebSocket,
      fetch: net.fetch,
    };
    const initial = openWorkspaceSyncSession(options);
    let restarted: WorkspaceSyncSession | undefined;
    try {
      await initial.ready;
      await createTaskOptimistically(initial, { id: "parent", title: "Parent" }).confirmed;
      for (const id of ["first", "second", "third"]) {
        await createTaskOptimistically(initial, { id, title: id, parentTaskId: "parent" })
          .confirmed;
      }
      await moveTasksOptimistically(initial, {
        ids: ["second"],
        parentTaskId: "parent",
        beforeTaskId: "first",
      }).confirmed;
      const rows = initial.getCollection(tasksCollectionDescriptor).list();
      const seq = initial.getSeq();
      net.setOnline(false);
      const unsafe = { id: "first", parentTaskId: null, title: "Keep this input" };
      const queue = (mutationId: string, payload: unknown) =>
        void initial.mutate({ mutationId, type: "tasks.update", payload }).catch(() => undefined);
      queue("legacy-parent-only", { id: "third", parentTaskId: null });
      queue("legacy-combined-edit", unsafe);
      await expect.poll(() => initial.getPendingCount()).toBe(2);
      initial.close();

      const request = indexedDB.open(workspaceSyncDbName(options.serviceOrigin, workspace.id));
      await once(request, "success");
      const db = request.result;
      const tx = db.transaction("meta", "readwrite");
      const oldRows = rows.map(({ sortKey: _sortKey, ...row }) => row);
      tx.objectStore("meta").put({
        key: "state",
        workspaceId: workspace.id,
        workspaceKey: "PAY",
        seq,
        updatedAt: 1,
      });
      tx.objectStore("meta").put({ key: "snapshot", collections: { tasks: oldRows } });
      await once(tx, "complete");
      db.close();

      const rejected: WorkspaceMutationRejection[] = [];
      net.setOnline(true);
      restarted = openWorkspaceSyncSession({
        ...options,
        onMutationRejected: (item) => rejected.push(item),
      });
      await restarted.ready;
      await restarted.waitForOutboxIdle();
      const tasks = restarted.getCollection(tasksCollectionDescriptor);
      const firstKey = tasks.get("first")?.sortKey;
      const secondKey = tasks.get("second")?.sortKey;
      expect(
        typeof firstKey === "string" && typeof secondKey === "string" && secondKey < firstKey,
      ).toBe(true);
      expect(tasks.get("third")).toMatchObject({ parentTaskId: null, sortKey: null });
      expect(net.sentMutationCounts.get("legacy-parent-only")).toBe(1);
      expect(net.sentMutationCounts.get("legacy-combined-edit")).toBeUndefined();
      expect(rejected).toMatchObject([
        { payload: unsafe, reason: expect.stringContaining("reapply") },
      ]);
      expect(await restarted.listArchivedMutations?.()).toMatchObject([{ payload: unsafe }]);
    } finally {
      restarted?.close();
      initial.close();
    }
  });

  it("rolls back rejected offline mutations (deleted Task & demoted Guest) with structured rejection reasons", async () => {
    const service = await startService();
    activeService = service;
    const d1 = await service.d1();

    const owner = await createTestAccount(d1, { name: "Owner", email: "owner@example.com" });
    const member = await createTestAccount(d1, { name: "Member", email: "member@example.com" });
    const workspace = await createWorkspaceViaApi(service, owner.sessionToken, {
      name: "Rejects",
      key: "REJ",
    });
    await joinMemberViaInviteLink(service, owner.sessionToken, member.sessionToken, workspace.id);

    const netOwner = createControllableMiniflareNetwork(service);
    const netMember = createControllableMiniflareNetwork(service);
    const rejections: WorkspaceMutationRejection[] = [];

    const ownerSession = openWorkspaceSyncSession({
      workspaceId: workspace.id,
      serviceOrigin: service.origin.origin,
      getToken: () => owner.sessionToken,
      collections: [tasksCollectionDescriptor],
      indexedDB: new IDBFactory(),
      broadcastChannel: null,
      connectWebSocket: netOwner.connectWebSocket,
      fetch: netOwner.fetch,
    });
    const memberSession = openWorkspaceSyncSession({
      workspaceId: workspace.id,
      serviceOrigin: service.origin.origin,
      getToken: () => member.sessionToken,
      collections: [tasksCollectionDescriptor],
      indexedDB: new IDBFactory(),
      broadcastChannel: null,
      reconnectBaseDelayMs: 25,
      onMutationRejected: (rejection) => rejections.push(rejection),
      connectWebSocket: netMember.connectWebSocket,
      fetch: netMember.fetch,
    });

    try {
      await Promise.all([ownerSession.ready, memberSession.ready]);
      const seeded = await createTaskOptimistically(ownerSession, { title: "Soon deleted" })
        .confirmed;
      await expect
        .poll(() => memberSession.getCollection(tasksCollectionDescriptor).get(seeded.id))
        .toMatchObject({ identifier: "REJ-1" });

      // 1. Member goes offline; Owner deletes REJ-1; Member edits REJ-1 while offline -> CONFLICT rollback with deleter name.
      netMember.setOnline(false);
      await expect.poll(() => memberSession.getStatus()).toBe("disconnected");

      await deleteTaskOptimistically(ownerSession, { id: seeded.id });
      const offlineEdit = updateTaskOptimistically(memberSession, {
        id: seeded.id,
        title: "Edited after owner deleted",
        mutationId: "mut-edit-already-gone",
      });
      expect(memberSession.getCollection(tasksCollectionDescriptor).get(seeded.id)?.title).toBe(
        "Edited after owner deleted",
      );

      netMember.setOnline(true);
      memberSession.reconnect();
      await expect(offlineEdit.confirmed).rejects.toMatchObject({ code: "CONFLICT" });
      expect(memberSession.getCollection(tasksCollectionDescriptor).get(seeded.id)).toBeUndefined();
      expect(rejections).toContainEqual(
        expect.objectContaining({
          mutationId: "mut-edit-already-gone",
          code: "CONFLICT",
          reason: "REJ-1 was deleted by Owner",
        }),
      );

      await verifyOfflineSubtreeReplay(
        ownerSession,
        memberSession,
        netMember.setOnline,
        rejections,
      );

      // 2. Member goes offline; Owner demotes Member to Guest via API; Member creates Task offline -> GUEST_READ_ONLY rollback.
      netMember.setOnline(false);
      await expect.poll(() => memberSession.getStatus()).toBe("disconnected");

      const demoteRes = await service.fetch(
        `/v1/workspaces/${workspace.id}/members/${member.accountId}/role`,
        {
          method: "PUT",
          headers: {
            Authorization: `Bearer ${owner.sessionToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ role: "guest" }),
        },
      );
      expect(demoteRes.status).toBe(200);

      const guestHandle = createTaskOptimistically(memberSession, {
        title: "Demoted guest task",
        mutationId: "mut-guest-create",
      });
      expect(
        memberSession.getCollection(tasksCollectionDescriptor).get(guestHandle.id),
      ).toBeDefined();

      netMember.setOnline(true);
      memberSession.reconnect();
      await expect(guestHandle.confirmed).rejects.toMatchObject({ code: "GUEST_READ_ONLY" });
      // Optimistic task rolled back locally and outbox is empty!
      expect(
        memberSession.getCollection(tasksCollectionDescriptor).get(guestHandle.id),
      ).toBeUndefined();
      expect(memberSession.getPendingCount()).toBe(0);
      expect(rejections).toContainEqual(
        expect.objectContaining({
          mutationId: "mut-guest-create",
          code: "GUEST_READ_ONLY",
          reason: expect.stringMatching(/read-only/i),
        }),
      );
    } finally {
      ownerSession.close();
      memberSession.close();
    }
  });

  it("streams full snapshots with progress callbacks, coordinates two tabs on one IndexedDB without duplicate sends, and purges removed members", async () => {
    const service = await startService();
    activeService = service;
    const d1 = await service.d1();

    const owner = await createTestAccount(d1, { name: "Owner", email: "owner@example.com" });
    const member = await createTestAccount(d1, { name: "Member", email: "member@example.com" });
    const offlineMember = await createTestAccount(d1, {
      name: "OfflineMember",
      email: "offline-member@example.com",
    });
    const workspace = await createWorkspaceViaApi(service, owner.sessionToken, {
      name: "Shared",
      key: "SHR",
    });
    const inviteToken = await createInviteLinkToken(service, owner.sessionToken, workspace.id);
    await joinMemberWithToken(service, member.sessionToken, inviteToken);
    await joinMemberWithToken(service, offlineMember.sessionToken, inviteToken);

    const netOwner = createControllableMiniflareNetwork(service);
    const netTabs = createControllableMiniflareNetwork(service);
    const netOfflineMember = createControllableMiniflareNetwork(service);
    const idbOwner = new IDBFactory();
    const sharedTabsIdb = new IDBFactory();
    const offlineMemberIdb = new IDBFactory();
    const sharedDbName = `seam1-tabs-${workspace.id}`;

    // Seed 2 Tasks as Owner first so Member's first connect receives a streamed snapshot with progress.
    const ownerSession = openWorkspaceSyncSession({
      workspaceId: workspace.id,
      serviceOrigin: service.origin.origin,
      getToken: () => owner.sessionToken,
      collections: [tasksCollectionDescriptor],
      indexedDB: idbOwner,
      broadcastChannel: null,
      connectWebSocket: netOwner.connectWebSocket,
      fetch: netOwner.fetch,
    });
    await ownerSession.ready;
    await createTaskOptimistically(ownerSession, { title: "Seeded 1" }).confirmed;
    await createTaskOptimistically(ownerSession, { title: "Seeded 2" }).confirmed;

    // Seed OfflineMember's IndexedDB replica, then close them so they are offline when removed.
    const offlineInit = openWorkspaceSyncSession({
      workspaceId: workspace.id,
      serviceOrigin: service.origin.origin,
      getToken: () => offlineMember.sessionToken,
      collections: [tasksCollectionDescriptor],
      indexedDB: offlineMemberIdb,
      broadcastChannel: null,
      connectWebSocket: netOfflineMember.connectWebSocket,
      fetch: netOfflineMember.fetch,
    });
    await offlineInit.ready;
    expect(offlineInit.getCollection(tasksCollectionDescriptor).size).toBe(2);
    offlineInit.close();

    const progressLog: WorkspaceSyncProgress[] = [];
    const tabA = openWorkspaceSyncSession({
      workspaceId: workspace.id,
      serviceOrigin: service.origin.origin,
      getToken: () => member.sessionToken,
      collections: [tasksCollectionDescriptor, taskStatusesCollectionDescriptor],
      indexedDB: sharedTabsIdb,
      dbName: sharedDbName,
      reconnectBaseDelayMs: 25,
      onProgress: (progress) => progressLog.push(progress),
      connectWebSocket: netTabs.connectWebSocket,
      fetch: netTabs.fetch,
    });
    const tabB = openWorkspaceSyncSession({
      workspaceId: workspace.id,
      serviceOrigin: service.origin.origin,
      getToken: () => member.sessionToken,
      collections: [tasksCollectionDescriptor, taskStatusesCollectionDescriptor],
      indexedDB: sharedTabsIdb,
      dbName: sharedDbName,
      reconnectBaseDelayMs: 25,
      onProgress: (progress) => progressLog.push(progress),
      connectWebSocket: netTabs.connectWebSocket,
      fetch: netTabs.fetch,
    });

    try {
      await Promise.all([tabA.ready, tabB.ready]);
      expect(tabA.isLeader() !== tabB.isLeader()).toBe(true);
      // Streamed snapshot includes 8 default statuses + 2 seeded Tasks = 10 items.
      expect(progressLog).toContainEqual({ loaded: 0, total: 10 });
      expect(progressLog).toContainEqual({ loaded: 10, total: 10 });

      // Both tabs see seeded Tasks.
      await expect.poll(() => tabA.getCollection(tasksCollectionDescriptor).size).toBe(2);
      await expect.poll(() => tabB.getCollection(tasksCollectionDescriptor).size).toBe(2);

      // Go offline: Tab A creates Task A, Tab B creates Task B.
      netTabs.setOnline(false);
      await expect.poll(() => tabA.getStatus()).toBe("disconnected");
      await expect.poll(() => tabB.getStatus()).toBe("disconnected");

      const hA = createTaskOptimistically(tabA, { title: "From Tab A", mutationId: "mut-tab-a" });
      const hB = createTaskOptimistically(tabB, { title: "From Tab B", mutationId: "mut-tab-b" });

      await expect.poll(() => tabA.getCollection(tasksCollectionDescriptor).size).toBe(4);
      await expect.poll(() => tabB.getCollection(tasksCollectionDescriptor).size).toBe(4);
      await expect.poll(() => tabA.getPendingCount()).toBe(2);
      await expect.poll(() => tabB.getPendingCount()).toBe(2);

      // Reconnect: each outbox mutation is sent strictly ONCE over the wire!
      netTabs.setOnline(true);
      tabA.reconnect();
      tabB.reconnect();

      await Promise.all([hA.confirmed, hB.confirmed]);
      expect(netTabs.sentMutationCounts.get("mut-tab-a")).toBe(1);
      expect(netTabs.sentMutationCounts.get("mut-tab-b")).toBe(1);

      await expect
        .poll(() =>
          tabA
            .getCollection(tasksCollectionDescriptor)
            .list()
            .map((t) => t.identifier ?? "")
            .sort((a, b) => a.localeCompare(b)),
        )
        .toEqual(["SHR-1", "SHR-2", "SHR-3", "SHR-4"]);
      await expect
        .poll(() =>
          tabB
            .getCollection(tasksCollectionDescriptor)
            .list()
            .map((t) => t.identifier ?? "")
            .sort((a, b) => a.localeCompare(b)),
        )
        .toEqual(["SHR-1", "SHR-2", "SHR-3", "SHR-4"]);

      // Remove Member via API -> BOTH tabs become revoked, clear memory, and purge the shared IndexedDB!
      const removeRes = await service.fetch(
        `/v1/workspaces/${workspace.id}/members/${member.accountId}`,
        {
          method: "DELETE",
          headers: { Authorization: `Bearer ${owner.sessionToken}` },
        },
      );
      expect(removeRes.status).toBe(200);

      await expect.poll(() => tabA.getStatus(), { timeout: 2_000 }).toBe("revoked");
      await expect.poll(() => tabB.getStatus(), { timeout: 2_000 }).toBe("revoked");
      expect(tabA.getCollection(tasksCollectionDescriptor).list()).toEqual([]);
      expect(tabB.getCollection(tasksCollectionDescriptor).list()).toEqual([]);

      const verifyStore = createIndexedDbWorkspaceStorage({
        workspaceId: workspace.id,
        serviceOrigin: service.origin.origin,
        dbName: sharedDbName,
        indexedDB: sharedTabsIdb,
      });
      await expect.poll(() => verifyStore.loadInitialState()).toBeNull();
      expect(await verifyStore.outboxStorage.keys()).toEqual([]);
      verifyStore.close();

      // Also remove OfflineMember while disconnected -> on next startup, 404 probe purges their IndexedDB!
      const removeOfflineRes = await service.fetch(
        `/v1/workspaces/${workspace.id}/members/${offlineMember.accountId}`,
        {
          method: "DELETE",
          headers: { Authorization: `Bearer ${owner.sessionToken}` },
        },
      );
      expect(removeOfflineRes.status).toBe(200);

      let offlineRevokedReason = "";
      const offlineReconnect = openWorkspaceSyncSession({
        workspaceId: workspace.id,
        serviceOrigin: service.origin.origin,
        getToken: () => offlineMember.sessionToken,
        collections: [tasksCollectionDescriptor],
        indexedDB: offlineMemberIdb,
        broadcastChannel: null,
        reconnectBaseDelayMs: 25,
        onAccessRevoked: (reason) => {
          offlineRevokedReason = reason;
        },
        connectWebSocket: netOfflineMember.connectWebSocket,
        fetch: netOfflineMember.fetch,
      });
      try {
        await expect.poll(() => offlineReconnect.getStatus(), { timeout: 2_000 }).toBe("revoked");
        expect(offlineRevokedReason).toBe("member_removed");
        expect(offlineReconnect.getCollection(tasksCollectionDescriptor).list()).toEqual([]);

        const verifyOfflineStore = createIndexedDbWorkspaceStorage({
          workspaceId: workspace.id,
          serviceOrigin: service.origin.origin,
          indexedDB: offlineMemberIdb,
        });
        await expect.poll(() => verifyOfflineStore.loadInitialState()).toBeNull();
        verifyOfflineStore.close();
      } finally {
        offlineReconnect.close();
      }
    } finally {
      tabA.close();
      tabB.close();
      ownerSession.close();
    }
  });
});
