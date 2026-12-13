// Seam 1: built sigo-server + real Durable Object SQLite (WorkspaceStore + CollabRoom) + real D1 + real R2
// in Miniflare, driven exclusively through `@sigo/collab/client`, `@sigo/workspaces/client`, and public HTTP/WS APIs.
import "fake-indexeddb/auto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  clearAllCollabStorage,
  createIndexedDbCollabPersistence,
  getCollabRevision,
  listCollabRevisions,
  openCollabDocument,
  restoreCollabRevision,
  type CollabConnectWebSocket,
  type CollabSessionError,
  type CollabWebSocket,
} from "@sigo/collab/client";
import {
  COLLAB_MAX_STATE_BYTES,
  COLLAB_ROOM_PROTOCOL,
  collabRoomPath,
  formatCollabRoomObjectName,
  formatProjectBriefRoomId,
  formatTaskDescriptionRoomId,
} from "@sigo/collab/schema";
import { TASK_SYNC_COLLECTIONS, tasksCollectionDescriptor } from "@sigo/tasks/client";
import { CREATE_TASK_MUTATION } from "@sigo/tasks/contract";
import {
  defineWorkspaceCollection,
  openWorkspaceSyncSession,
  projectsCollectionDescriptor,
  type WorkspaceSyncConnectWebSocket,
  type WorkspaceSyncWebSocket,
} from "@sigo/workspaces/client";
import {
  CREATE_PROJECT_MUTATION,
  DELETE_PROJECT_MUTATION,
  RESTORE_PROJECT_MUTATION,
} from "@sigo/workspaces/contract";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";

import { createTestAccount, seedSigningKey, signWithTestKey } from "./accounts.ts";
import { startService, type TestService } from "./service.ts";

let activeService: TestService | undefined;
const tempDirs: string[] = [];

afterEach(async () => {
  await activeService?.dispose();
  activeService = undefined;
  await clearAllCollabStorage();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

const testTaskRowSchema = z.object({
  id: z.string(),
  title: z.string(),
  descriptionMarkdown: z.string(),
});
const testTasksCollection = defineWorkspaceCollection({
  name: "collab_test_tasks",
  schema: testTaskRowSchema,
  getKey: (item) => item.id,
});

function createMiniflareCollabConnector(
  service: TestService,
  options?: { readonly origin?: string; readonly useSubprotocolOnly?: boolean },
): CollabConnectWebSocket {
  return async (wsUrl, protocols, headers) => {
    const parsed = new URL(wsUrl);
    const requestHeaders: Record<string, string> = {
      Upgrade: "websocket",
      ...(options?.origin !== undefined && { Origin: options.origin }),
      ...(options?.useSubprotocolOnly
        ? { "Sec-WebSocket-Protocol": protocols.join(", ") }
        : {
            "Sec-WebSocket-Protocol": protocols.join(", "),
            ...headers,
          }),
    };
    const response = await service.dispatchApi(`${parsed.pathname}${parsed.search}`, {
      headers: requestHeaders,
    });
    if (response.status !== 101 || !response.webSocket) {
      throw new Error(`CollabRoom upgrade failed with status ${String(response.status)}`);
    }
    const raw = response.webSocket;
    raw.accept();
    let open = true;
    raw.addEventListener("close", () => {
      open = false;
    });
    const adapted: CollabWebSocket = {
      get readyState() {
        return open ? 1 : 3;
      },
      send(data) {
        if (typeof data === "string") {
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
        raw.close(code, reason);
      },
      addEventListener(type, listener) {
        if (type === "message") {
          raw.addEventListener("message", (event) => listener({ data: event.data }));
        } else if (type === "close") {
          raw.addEventListener("close", (event) =>
            listener({ code: event.code, reason: event.reason }),
          );
        } else if (type === "error") {
          raw.addEventListener("error", () => listener({}));
        }
      },
    };
    return adapted;
  };
}

function createMiniflareSyncConnector(service: TestService): WorkspaceSyncConnectWebSocket {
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
      throw new Error(`Sync upgrade failed with status ${String(response.status)}`);
    }
    const raw = response.webSocket;
    raw.accept();
    let open = true;
    raw.addEventListener("close", () => {
      open = false;
    });
    const adapted: WorkspaceSyncWebSocket = {
      get readyState() {
        return open ? 1 : 3;
      },
      send(data) {
        if (typeof data === "string" || data instanceof ArrayBuffer) raw.send(data);
        else if (ArrayBuffer.isView(data)) {
          const copy = new Uint8Array(data.byteLength);
          copy.set(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
          raw.send(copy);
        }
      },
      close(code, reason) {
        open = false;
        raw.close(code, reason);
      },
      addEventListener(type, listener, listenerOptions) {
        if (!listener) return;
        const invoke = (event: unknown) => {
          if (typeof listener === "function") Reflect.apply(listener, null, [event]);
          else Reflect.apply(listener.handleEvent, listener, [event]);
        };
        if (type === "message") raw.addEventListener("message", invoke, listenerOptions);
        else if (type === "close") raw.addEventListener("close", invoke, listenerOptions);
        else if (type === "error") raw.addEventListener("error", invoke, listenerOptions);
      },
      removeEventListener() {
        // Test adapter releases listeners on close.
      },
    };
    return adapted;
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
  return z.object({ id: z.string(), key: z.string() }).parse(await response.json());
}

async function joinMemberViaInviteLink(
  service: TestService,
  ownerToken: string,
  memberToken: string,
  workspaceId: string,
  role: "member" | "guest" = "member",
) {
  // Disable first if previously enabled so re-enabling issues a fresh raw token with the requested role.
  await service.fetch(`/v1/workspaces/${workspaceId}/invite-link`, {
    method: "PUT",
    headers: {
      Authorization: `Bearer ${ownerToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ enabled: false, role, expires: "7d" }),
  });
  const setLink = await service.fetch(`/v1/workspaces/${workspaceId}/invite-link`, {
    method: "PUT",
    headers: {
      Authorization: `Bearer ${ownerToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ enabled: true, role, expires: "7d" }),
  });
  expect(setLink.status).toBe(200);
  const { token } = z.object({ token: z.string() }).parse(await setLink.json());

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

async function roomHasStoredState(
  service: TestService,
  workspaceId: string,
  roomId: string,
): Promise<boolean> {
  const res = await service.fetch(
    `/__test/room-has-state?workspaceId=${encodeURIComponent(workspaceId)}&roomId=${encodeURIComponent(roomId)}`,
  );
  expect(res.status).toBe(200);
  return z.object({ hasState: z.boolean() }).parse(await res.json()).hasState;
}

describe("CollabRoom collaborative rich-text kernel (Seam 1)", () => {
  it("syncs, restores, and retries purging the collaborative Project brief", async () => {
    const service = await startService({ collabHost: true });
    activeService = service;
    const db = await service.d1();
    const alice = await createTestAccount(db, { name: "Alice", email: "alice@example.com" });
    const bob = await createTestAccount(db, { name: "Bob", email: "bob@example.com" });
    const workspace = await createWorkspaceViaApi(service, alice.sessionToken, {
      name: "Payments",
      key: "PAY",
    });
    await joinMemberViaInviteLink(service, alice.sessionToken, bob.sessionToken, workspace.id);

    const projectId = crypto.randomUUID();
    const roomId = formatProjectBriefRoomId(projectId);
    const rooms = await service.miniflare.getDurableObjectNamespace("COLLAB_ROOM", "sigo-server");
    const room = rooms.get(
      rooms.idFromName(formatCollabRoomObjectName(workspace.id, roomId)),
    ) as unknown as {
      pauseNextSnapshot(): Promise<void>;
      resumeSnapshot(): Promise<void>;
    };
    const sync = openWorkspaceSyncSession({
      workspaceId: workspace.id,
      serviceOrigin: service.origin.origin,
      getToken: () => alice.sessionToken,
      collections: [projectsCollectionDescriptor],
      connectWebSocket: createMiniflareSyncConnector(service),
      fetch: createMiniflareFetch(service),
    });

    const currentRooms = async () => {
      const response = await service.fetch(`/__test/list-rooms?workspaceId=${workspace.id}`);
      expect(response.status).toBe(200);
      return z
        .object({ rooms: z.array(z.object({ roomId: z.string() })) })
        .parse(await response.json()).rooms;
    };
    const editor = (
      account: typeof alice,
      persistence: ReturnType<typeof createIndexedDbCollabPersistence>,
    ) =>
      openCollabDocument({
        workspaceId: workspace.id,
        roomId,
        serviceOrigin: service.origin.origin,
        getToken: () => account.sessionToken,
        user: { name: account === alice ? "Alice" : "Bob", accountId: account.accountId },
        persistence,
        connectWebSocket: createMiniflareCollabConnector(service, {
          origin: service.webOrigin,
          useSubprotocolOnly: true,
        }),
      });
    const alicePersistence = createIndexedDbCollabPersistence("sigo-project-brief-alice");
    const bobPersistence = createIndexedDbCollabPersistence("sigo-project-brief-bob");
    let a: ReturnType<typeof editor> | undefined;
    let b: ReturnType<typeof editor> | undefined;
    try {
      await sync.ready;
      await sync.mutate({
        mutationId: "create-project",
        type: CREATE_PROJECT_MUTATION,
        payload: { id: projectId, name: "Payments v2", briefMarkdown: "## Goal" },
      });
      const project = () => sync.getCollection(projectsCollectionDescriptor).get(projectId);
      await expect.poll(() => project()?.briefMarkdown).toBe("## Goal");
      expect(await currentRooms()).toEqual([]);

      const firstEditor = editor(alice, alicePersistence);
      a = firstEditor;
      await firstEditor.synced;
      expect(firstEditor.getMarkdown()).toBe("## Goal");
      expect(await currentRooms()).toEqual([{ roomId }]);

      const secondEditor = editor(bob, bobPersistence);
      b = secondEditor;
      await secondEditor.synced;
      firstEditor.setLocalSelection({ anchor: 1, head: 3 });
      await expect
        .poll(() =>
          secondEditor
            .getRemoteStates()
            .some(
              ({ user, cursor }) =>
                user?.name === "Alice" && cursor?.anchor === 1 && cursor.head === 3,
            ),
        )
        .toBe(true);

      firstEditor.setOnline(false);
      firstEditor.appendParagraph("Alice worked offline.");
      await firstEditor.flushPersistence();
      // Reconnect after Bob's snapshot reaches WorkspaceStore but before the room marks it clean.
      await room.pauseNextSnapshot();
      secondEditor.appendParagraph("Bob worked online.");
      await expect.poll(() => project()?.briefMarkdown).toContain("Bob worked online.");
      firstEditor.setOnline(true);

      await expect.poll(() => firstEditor.getMarkdown()).toContain("Bob worked online.");
      await expect.poll(() => secondEditor.getMarkdown()).toContain("Alice worked offline.");
      expect(firstEditor.getMarkdown()).toBe(secondEditor.getMarkdown());
      await room.resumeSnapshot();
      await expect.poll(() => project()?.briefMarkdown).toBe(firstEditor.getMarkdown());
      const lifecycle = (type: string, mutationId: string) =>
        sync.mutate({ mutationId, type, payload: { id: projectId } });
      await lifecycle(DELETE_PROJECT_MUTATION, "delete-project");
      await expect.poll(() => secondEditor.getStatus()).toBe("disconnected");
      const connectToDeleted = await service.dispatchApi(collabRoomPath(workspace.id, roomId), {
        headers: { Upgrade: "websocket", Authorization: `Bearer ${alice.sessionToken}` },
      });
      expect(connectToDeleted.status).toBe(404);
      expect(await roomHasStoredState(service, workspace.id, roomId)).toBe(true);

      await lifecycle(RESTORE_PROJECT_MUTATION, "restore-project");
      await firstEditor.destroy();
      await secondEditor.destroy();
      a = editor(alice, alicePersistence);
      await a.synced;
      expect(a.getMarkdown()).toContain("Bob worked online.");
      await a.destroy();
      a = undefined;
      b = undefined;

      await lifecycle(DELETE_PROJECT_MUTATION, "delete-project-for-purge");
      const failNext = await service.fetch(
        `/__test/fail-next-room-purge?workspaceId=${workspace.id}&roomId=${encodeURIComponent(roomId)}`,
        { method: "POST" },
      );
      expect(failNext.status).toBe(200);
      const advanceAlarm = async (ms: number) => {
        const response = await service.fetch(
          `/__test/advance-alarm?workspaceId=${workspace.id}&ms=${ms}`,
          { method: "POST" },
        );
        expect(response.status).toBe(200);
      };
      await advanceAlarm(30 * 24 * 60 * 60 * 1000);
      await expect.poll(project).toBeUndefined();
      expect(await currentRooms()).toEqual([{ roomId }]);
      expect(await roomHasStoredState(service, workspace.id, roomId)).toBe(true);
      await expect(
        sync.mutate({
          mutationId: "reuse-project-id-during-purge",
          type: CREATE_PROJECT_MUTATION,
          payload: { id: projectId, name: "Another Project" },
        }),
      ).rejects.toMatchObject({
        code: "CONFLICT",
        message: "That Project ID is still being purged.",
      });

      await advanceAlarm(60_000);
      expect(await currentRooms()).toEqual([]);
      expect(await roomHasStoredState(service, workspace.id, roomId)).toBe(false);
    } finally {
      await room.resumeSnapshot();
      sync.close();
      await a?.destroy();
      await b?.destroy();
      await alicePersistence.clearAll();
      await bobPersistence.clearAll();
    }
  });

  it("merges concurrent edits, offline edits on reconnect, and broadcasts awareness cursors/selections/names", async () => {
    const service = await startService({ collabHost: true });
    activeService = service;
    const d1 = await service.d1();

    const alice = await createTestAccount(d1, { name: "Alice", email: "alice@example.com" });
    const bob = await createTestAccount(d1, { name: "Bob", email: "bob@example.com" });
    const workspace = await createWorkspaceViaApi(service, alice.sessionToken, {
      name: "Payments",
      key: "PAY",
    });
    await joinMemberViaInviteLink(service, alice.sessionToken, bob.sessionToken, workspace.id);

    const syncSession = openWorkspaceSyncSession({
      workspaceId: workspace.id,
      serviceOrigin: service.origin.origin,
      getToken: () => alice.sessionToken,
      collections: [testTasksCollection],
      connectWebSocket: createMiniflareSyncConnector(service),
      fetch: createMiniflareFetch(service),
    });
    await syncSession.ready;

    // Client-created Task sends NO description markdown (seedMarkdown omitted).
    const taskId = "task-collab-1";
    await syncSession.mutate({
      mutationId: "create-1",
      type: "collab_test.create",
      payload: { id: taskId, title: "Concurrent description" },
    });

    const roomId = formatTaskDescriptionRoomId(taskId);
    const persistenceA = createIndexedDbCollabPersistence("sigo-collab-test-a");
    const persistenceB = createIndexedDbCollabPersistence("sigo-collab-test-b");

    const clientA = openCollabDocument({
      workspaceId: workspace.id,
      roomId,
      serviceOrigin: service.origin.origin,
      getToken: () => alice.sessionToken,
      user: { name: "Alice", color: "#2563eb", accountId: alice.accountId },
      persistence: persistenceA,
      connectWebSocket: createMiniflareCollabConnector(service, {
        origin: service.webOrigin,
        useSubprotocolOnly: true,
      }),
    });
    const clientB = openCollabDocument({
      workspaceId: workspace.id,
      roomId,
      serviceOrigin: service.origin.origin,
      getToken: () => bob.sessionToken,
      user: { name: "Bob", color: "#16a34a", accountId: bob.accountId },
      persistence: persistenceB,
      connectWebSocket: createMiniflareCollabConnector(service),
    });

    try {
      await Promise.all([clientA.synced, clientB.synced]);

      // 1. Concurrent edits from both clients converge and preserve both edits.
      clientA.appendParagraph("Alice concurrent edit");
      clientB.appendParagraph("Bob concurrent edit");

      await expect.poll(() => clientA.getMarkdown()).toContain("Bob concurrent edit");
      await expect.poll(() => clientB.getMarkdown()).toContain("Alice concurrent edit");
      expect(clientA.getMarkdown()).toBe(clientB.getMarkdown());

      // 2. Awareness transmits cursor, selection, and member name.
      clientA.setLocalSelection({ anchor: 3, head: 12 });
      await expect
        .poll(() => clientB.getRemoteStates().find((peer) => peer.user?.name === "Alice"))
        .toMatchObject({
          user: { name: "Alice", color: "#2563eb" },
          cursor: { anchor: 3, head: 12 },
        });

      // 3. Offline edit on Client A + online edit on Client B -> automatic merge on reconnect without conflict.
      clientA.setOnline(false);
      await expect.poll(() => clientA.getStatus()).toBe("offline");

      clientA.appendParagraph("Alice wrote while offline");
      await clientA.flushPersistence();

      clientB.appendParagraph("Bob wrote while online");
      await expect.poll(() => clientB.getMarkdown()).toContain("Bob wrote while online");

      clientA.setOnline(true);
      await expect.poll(() => clientA.getStatus()).toBe("synced");

      await expect.poll(() => clientA.getMarkdown()).toContain("Bob wrote while online");
      await expect.poll(() => clientB.getMarkdown()).toContain("Alice wrote while offline");
      expect(clientA.getMarkdown()).toBe(clientB.getMarkdown());
    } finally {
      await clientA.destroy();
      await clientB.destroy();
      await persistenceA.clearAll();
      await persistenceB.clearAll();
      syncSession.close();
    }
  });

  it("persists every update to SQLite log before broadcast and restores cleanly across forced Worker restarts and hibernation", async () => {
    const persistRoot = mkdtempSync(join(tmpdir(), "sigo-collab-durability-"));
    tempDirs.push(persistRoot);
    const service = await startService({ collabHost: true, persistRoot });
    activeService = service;
    const d1 = await service.d1();

    const alice = await createTestAccount(d1, { name: "Alice", email: "alice@example.com" });
    const bob = await createTestAccount(d1, { name: "Bob", email: "bob@example.com" });
    const workspace = await createWorkspaceViaApi(service, alice.sessionToken, {
      name: "Durable",
      key: "DUR",
    });
    await joinMemberViaInviteLink(service, alice.sessionToken, bob.sessionToken, workspace.id);

    const syncSession = openWorkspaceSyncSession({
      workspaceId: workspace.id,
      serviceOrigin: service.origin.origin,
      getToken: () => alice.sessionToken,
      collections: [testTasksCollection],
      connectWebSocket: createMiniflareSyncConnector(service),
      fetch: createMiniflareFetch(service),
    });
    await syncSession.ready;

    const taskId = "task-durable-1";
    await syncSession.mutate({
      mutationId: "create-durable",
      type: "collab_test.create",
      payload: { id: taskId, title: "Durable doc" },
    });
    syncSession.close();

    const roomId = formatTaskDescriptionRoomId(taskId);

    const clientA = openCollabDocument({
      workspaceId: workspace.id,
      roomId,
      serviceOrigin: service.origin.origin,
      getToken: () => alice.sessionToken,
      persistence: false,
      connectWebSocket: createMiniflareCollabConnector(service),
    });
    const clientB = openCollabDocument({
      workspaceId: workspace.id,
      roomId,
      serviceOrigin: service.origin.origin,
      getToken: () => bob.sessionToken,
      persistence: false,
      connectWebSocket: createMiniflareCollabConnector(service),
    });

    await Promise.all([clientA.synced, clientB.synced]);
    clientA.appendParagraph("Logged before broadcast");
    // Wait until Bob actually received the broadcast, then IMMEDIATELY kill/restart Miniflare!
    await expect.poll(() => clientB.getMarkdown()).toContain("Logged before broadcast");

    await clientA.destroy();
    await clientB.destroy();

    // Force DO eviction / Worker restart.
    await service.restart();

    // Fresh client with NO local IndexedDB connects after restart -> restores from SQLite log/snapshot.
    const clientC = openCollabDocument({
      workspaceId: workspace.id,
      roomId,
      serviceOrigin: service.origin.origin,
      getToken: () => alice.sessionToken,
      persistence: false,
      connectWebSocket: createMiniflareCollabConnector(service),
    });
    try {
      await clientC.synced;
      await expect.poll(() => clientC.getMarkdown()).toContain("Logged before broadcast");

      // Add a second edit after wakeup, wait for compaction + another restart, and verify both survive.
      clientC.appendParagraph("Added after first wake");
      await new Promise((resolve) => setTimeout(resolve, 350));
    } finally {
      await clientC.destroy();
    }

    await service.restart();

    const clientD = openCollabDocument({
      workspaceId: workspace.id,
      roomId,
      serviceOrigin: service.origin.origin,
      getToken: () => bob.sessionToken,
      persistence: false,
      connectWebSocket: createMiniflareCollabConnector(service),
    });
    try {
      await clientD.synced;
      await expect.poll(() => clientD.getMarkdown()).toContain("Logged before broadcast");
      await expect.poll(() => clientD.getMarkdown()).toContain("Added after first wake");
    } finally {
      await clientD.destroy();
    }
  });

  it("enforces self-admission (non-member, deleted Task, Guest read-only, Desktop JWT) and live lifecycle hooks (removal, demotion, restore, purge)", async () => {
    const service = await startService({ collabHost: true });
    activeService = service;
    const d1 = await service.d1();

    const owner = await createTestAccount(d1, { name: "Owner", email: "owner@example.com" });
    const member = await createTestAccount(d1, { name: "Member", email: "member@example.com" });
    const guest = await createTestAccount(d1, { name: "Guest", email: "guest@example.com" });
    const outsider = await createTestAccount(d1, {
      name: "Outsider",
      email: "outsider@example.com",
    });
    await seedSigningKey(d1);

    const workspace = await createWorkspaceViaApi(service, owner.sessionToken, {
      name: "Access",
      key: "ACC",
    });
    await joinMemberViaInviteLink(
      service,
      owner.sessionToken,
      member.sessionToken,
      workspace.id,
      "member",
    );
    await joinMemberViaInviteLink(
      service,
      owner.sessionToken,
      guest.sessionToken,
      workspace.id,
      "guest",
    );

    const syncSession = openWorkspaceSyncSession({
      workspaceId: workspace.id,
      serviceOrigin: service.origin.origin,
      getToken: () => owner.sessionToken,
      collections: [testTasksCollection],
      connectWebSocket: createMiniflareSyncConnector(service),
      fetch: createMiniflareFetch(service),
    });
    await syncSession.ready;

    const taskId = "task-access-1";
    const roomId = formatTaskDescriptionRoomId(taskId);
    await syncSession.mutate({
      mutationId: "create-access",
      type: "collab_test.create",
      payload: { id: taskId, title: "Access control task" },
    });

    // 1. Non-member refused with 404 (identical to nonexistent Task).
    const outsiderRes = await service.dispatchApi(collabRoomPath(workspace.id, roomId), {
      headers: {
        Upgrade: "websocket",
        "Sec-WebSocket-Protocol": `${COLLAB_ROOM_PROTOCOL}, ${outsider.sessionToken}`,
      },
    });
    const missingTaskRes = await service.dispatchApi(
      collabRoomPath(workspace.id, formatTaskDescriptionRoomId("task-does-not-exist")),
      {
        headers: {
          Upgrade: "websocket",
          "Sec-WebSocket-Protocol": `${COLLAB_ROOM_PROTOCOL}, ${owner.sessionToken}`,
        },
      },
    );
    expect(outsiderRes.status).toBe(404);
    expect(missingTaskRes.status).toBe(404);

    // 2. Owner connects using a Desktop Account JWT; Guest connects read-only; Member connects read/write.
    const desktopJwt = await signWithTestKey(
      {
        sub: owner.accountId,
        iss: service.origin.origin,
        aud: service.origin.origin,
        exp: Math.floor(Date.now() / 1000) + 600,
      },
      "JWT",
    );
    const ownerClient = openCollabDocument({
      workspaceId: workspace.id,
      roomId,
      serviceOrigin: service.origin.origin,
      getToken: () => desktopJwt,
      persistence: false,
      connectWebSocket: createMiniflareCollabConnector(service, {
        origin: "sigo-local://workbench",
        useSubprotocolOnly: true,
      }),
    });
    const guestErrors: CollabSessionError[] = [];
    const guestClient = openCollabDocument({
      workspaceId: workspace.id,
      roomId,
      serviceOrigin: service.origin.origin,
      getToken: () => guest.sessionToken,
      persistence: false,
      onError: (err) => guestErrors.push(err),
      connectWebSocket: createMiniflareCollabConnector(service),
    });
    const memberPersistence = createIndexedDbCollabPersistence("sigo-collab-member-revoke");
    let memberRevoked = false;
    const memberClient = openCollabDocument({
      workspaceId: workspace.id,
      roomId,
      serviceOrigin: service.origin.origin,
      getToken: () => member.sessionToken,
      persistence: memberPersistence,
      onRevoked: () => {
        memberRevoked = true;
      },
      connectWebSocket: createMiniflareCollabConnector(service),
    });

    try {
      await Promise.all([ownerClient.synced, guestClient.synced, memberClient.synced]);

      // Owner writes -> Guest & Member both receive live update.
      ownerClient.appendParagraph("Owner line");
      await expect.poll(() => guestClient.getMarkdown()).toContain("Owner line");
      await expect.poll(() => memberClient.getMarkdown()).toContain("Owner line");

      // Guest attempts to write -> dropped by server (Owner never sees Guest text, Guest gets read_only error).
      guestClient.appendParagraph("Guest forbidden edit");
      await expect.poll(() => guestErrors.some((e) => e.code === "read_only")).toBe(true);
      await new Promise((resolve) => setTimeout(resolve, 150));
      expect(ownerClient.getMarkdown()).not.toContain("Guest forbidden edit");

      // 3. Demote Member -> Guest: open socket immediately switches to read-only!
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
      await expect.poll(() => memberClient.isReadOnly()).toBe(true);

      memberClient.appendParagraph("Demoted member forbidden edit");
      await new Promise((resolve) => setTimeout(resolve, 150));
      expect(ownerClient.getMarkdown()).not.toContain("Demoted member forbidden edit");

      // 4. Remove Member: open room connection is closed immediately and local IDB is cleared!
      await memberClient.flushPersistence();
      expect(await memberPersistence.load(workspace.id, roomId)).not.toBeNull();

      const removeRes = await service.fetch(
        `/v1/workspaces/${workspace.id}/members/${member.accountId}`,
        {
          method: "DELETE",
          headers: { Authorization: `Bearer ${owner.sessionToken}` },
        },
      );
      expect(removeRes.status).toBe(200);
      await expect.poll(() => memberRevoked).toBe(true);
      expect(memberClient.getStatus()).toBe("revoked");
      await expect.poll(() => memberPersistence.load(workspace.id, roomId)).toBeNull();

      // 5. Soft-delete Task -> closes open room sockets and refuses new connects; restore -> reconnectable!
      await syncSession.mutate({
        mutationId: "delete-access",
        type: "collab_test.delete",
        payload: { id: taskId },
      });
      await expect.poll(() => ownerClient.getStatus()).toBe("disconnected");

      const deletedConnect = await service.dispatchApi(collabRoomPath(workspace.id, roomId), {
        headers: {
          Upgrade: "websocket",
          Authorization: `Bearer ${owner.sessionToken}`,
        },
      });
      expect(deletedConnect.status).toBe(404);

      await syncSession.mutate({
        mutationId: "restore-access",
        type: "collab_test.restore",
        payload: { id: taskId },
      });

      const reopened = openCollabDocument({
        workspaceId: workspace.id,
        roomId,
        serviceOrigin: service.origin.origin,
        getToken: () => owner.sessionToken,
        persistence: false,
        connectWebSocket: createMiniflareCollabConnector(service),
      });
      await reopened.synced;
      await expect.poll(() => reopened.getMarkdown()).toContain("Owner line");
      await reopened.destroy();

      // 6. Permanently purge Task -> clears CollabRoom SQLite storage via WorkspaceStore ws_rooms registry!
      expect(await roomHasStoredState(service, workspace.id, roomId)).toBe(true);
      await syncSession.mutate({
        mutationId: "purge-access",
        type: "collab_test.purge",
        payload: { id: taskId },
      });
      expect(await roomHasStoredState(service, workspace.id, roomId)).toBe(false);

      // 7. Create another Task, write state, then permanently purge Workspace -> clears CollabRoom storage!
      const task2 = "task-ws-purge-1";
      const room2 = formatTaskDescriptionRoomId(task2);
      await syncSession.mutate({
        mutationId: "create-ws-purge",
        type: "collab_test.create",
        payload: { id: task2, title: "Workspace purge test" },
      });
      const c2 = openCollabDocument({
        workspaceId: workspace.id,
        roomId: room2,
        serviceOrigin: service.origin.origin,
        getToken: () => owner.sessionToken,
        persistence: false,
        connectWebSocket: createMiniflareCollabConnector(service),
      });
      await c2.synced;
      c2.appendParagraph("Will be purged with workspace");
      await expect.poll(() => roomHasStoredState(service, workspace.id, room2)).toBe(true);

      const purgeWsRes = await service.fetch(
        `/__test/purge-workspace?workspaceId=${encodeURIComponent(workspace.id)}`,
        { method: "POST" },
      );
      expect(purgeWsRes.status).toBe(200);
      expect(await roomHasStoredState(service, workspace.id, room2)).toBe(false);
      await c2.destroy();
    } finally {
      await ownerClient.destroy();
      await guestClient.destroy();
      await memberClient.destroy();
      await memberPersistence.clearAll();
      syncSession.close();
    }
  });

  it("seeds Bot/API markdown once without duplication under concurrent first opens, and syncs client-created Tasks without duplication", async () => {
    const service = await startService({ collabHost: true });
    activeService = service;
    const d1 = await service.d1();

    const alice = await createTestAccount(d1, { name: "Alice", email: "alice@example.com" });
    const bob = await createTestAccount(d1, { name: "Bob", email: "bob@example.com" });
    const workspace = await createWorkspaceViaApi(service, alice.sessionToken, {
      name: "Seeding",
      key: "SED",
    });
    await joinMemberViaInviteLink(service, alice.sessionToken, bob.sessionToken, workspace.id);

    const syncSession = openWorkspaceSyncSession({
      workspaceId: workspace.id,
      serviceOrigin: service.origin.origin,
      getToken: () => alice.sessionToken,
      collections: [testTasksCollection],
      connectWebSocket: createMiniflareSyncConnector(service),
      fetch: createMiniflareFetch(service),
    });
    await syncSession.ready;

    // 1. Bot/API Task created with seedMarkdown: two clients open simultaneously -> seeded ONCE, zero duplication!
    const botTaskId = "task-bot-seed-1";
    const botRoomId = formatTaskDescriptionRoomId(botTaskId);
    const seedMarkdown = "# Bot spec\n\n- [ ] Verify single seed";
    await syncSession.mutate({
      mutationId: "create-bot-task",
      type: "collab_test.create",
      payload: { id: botTaskId, title: "Bot seeded task", seedMarkdown },
    });

    const botClientA = openCollabDocument({
      workspaceId: workspace.id,
      roomId: botRoomId,
      serviceOrigin: service.origin.origin,
      getToken: () => alice.sessionToken,
      persistence: false,
      connectWebSocket: createMiniflareCollabConnector(service),
    });
    const botClientB = openCollabDocument({
      workspaceId: workspace.id,
      roomId: botRoomId,
      serviceOrigin: service.origin.origin,
      getToken: () => bob.sessionToken,
      persistence: false,
      connectWebSocket: createMiniflareCollabConnector(service),
    });

    try {
      await Promise.all([botClientA.synced, botClientB.synced]);
      await expect.poll(() => botClientA.getMarkdown()).toBe(seedMarkdown);
      await expect.poll(() => botClientB.getMarkdown()).toBe(seedMarkdown);
      // Confirm no duplicate heading occurred.
      expect(botClientA.getMarkdown().split("# Bot spec").length - 1).toBe(1);
    } finally {
      await botClientA.destroy();
      await botClientB.destroy();
    }

    // 2. Client-created Task sends NO description markdown; client edits locally first, syncs once -> no duplication!
    const clientTaskId = "task-client-created-1";
    const clientRoomId = formatTaskDescriptionRoomId(clientTaskId);
    await syncSession.mutate({
      mutationId: "create-client-task",
      type: "collab_test.create",
      payload: { id: clientTaskId, title: "Client created task" },
    });

    const creatorClient = openCollabDocument({
      workspaceId: workspace.id,
      roomId: clientRoomId,
      serviceOrigin: service.origin.origin,
      getToken: () => alice.sessionToken,
      online: false,
      persistence: false,
      connectWebSocket: createMiniflareCollabConnector(service),
    });
    await creatorClient.localReady;
    creatorClient.setMarkdown("# Client authored\n\n- [ ] Ship v1");
    creatorClient.setOnline(true);
    await creatorClient.synced;

    const peerClient = openCollabDocument({
      workspaceId: workspace.id,
      roomId: clientRoomId,
      serviceOrigin: service.origin.origin,
      getToken: () => bob.sessionToken,
      persistence: false,
      connectWebSocket: createMiniflareCollabConnector(service),
    });
    try {
      await peerClient.synced;
      await expect.poll(() => peerClient.getMarkdown()).toBe("# Client authored\n\n- [ ] Ship v1");
      expect(peerClient.getMarkdown().split("# Client authored").length - 1).toBe(1);
    } finally {
      await creatorClient.destroy();
      await peerClient.destroy();
      syncSession.close();
    }
  });

  it("writes back markdown snapshots, closes Description revisions on room empty and idle alarm, restores history as a new revision, and enforces 512 KB cap", async () => {
    const service = await startService({ collabHost: true });
    activeService = service;
    const d1 = await service.d1();

    const alice = await createTestAccount(d1, { name: "Alice", email: "alice@example.com" });
    const bob = await createTestAccount(d1, { name: "Bob", email: "bob@example.com" });
    const workspace = await createWorkspaceViaApi(service, alice.sessionToken, {
      name: "Revisions",
      key: "REV",
    });
    await joinMemberViaInviteLink(service, alice.sessionToken, bob.sessionToken, workspace.id);

    const syncSession = openWorkspaceSyncSession({
      workspaceId: workspace.id,
      serviceOrigin: service.origin.origin,
      getToken: () => alice.sessionToken,
      collections: [testTasksCollection],
      connectWebSocket: createMiniflareSyncConnector(service),
      fetch: createMiniflareFetch(service),
    });
    await syncSession.ready;

    const taskId = "task-rev-1";
    const roomId = formatTaskDescriptionRoomId(taskId);
    await syncSession.mutate({
      mutationId: "create-rev-task",
      type: "collab_test.create",
      payload: { id: taskId, title: "Revision test task" },
    });

    const apiFetch = createMiniflareFetch(service);
    const revApiOpts = {
      serviceOrigin: service.origin.origin,
      workspaceId: workspace.id,
      roomId,
      getToken: () => alice.sessionToken,
      fetch: apiFetch,
    };

    // 1. Both Alice and Bob edit -> markdown snapshot back-written and broadcast to Workspace sync client!
    const clientA = openCollabDocument({
      workspaceId: workspace.id,
      roomId,
      serviceOrigin: service.origin.origin,
      getToken: () => alice.sessionToken,
      persistence: false,
      connectWebSocket: createMiniflareCollabConnector(service),
    });
    const clientB = openCollabDocument({
      workspaceId: workspace.id,
      roomId,
      serviceOrigin: service.origin.origin,
      getToken: () => bob.sessionToken,
      persistence: false,
      connectWebSocket: createMiniflareCollabConnector(service),
    });

    await Promise.all([clientA.synced, clientB.synced]);
    clientA.appendParagraph("Version one by Alice");
    await expect.poll(() => clientB.getMarkdown()).toContain("Version one by Alice");
    clientB.appendParagraph("Version one by Bob");
    await expect.poll(() => clientA.getMarkdown()).toContain("Version one by Bob");

    // Workspace sync client receives the debounced markdown snapshot broadcast automatically!
    const tasksCollection = syncSession.getCollection(testTasksCollection);
    await expect
      .poll(() => tasksCollection.get(taskId)?.descriptionMarkdown, { timeout: 3_000 })
      .toContain("Version one by Bob");

    // 2. Both leave (room empties) -> closes Description revision #1 listing BOTH Alice and Bob!
    await clientA.destroy();
    await clientB.destroy();

    await expect
      .poll(async () => (await listCollabRevisions(revApiOpts)).length, { timeout: 3_000 })
      .toBe(1);
    const revsAfterEmpty = await listCollabRevisions(revApiOpts);
    const rev1 = revsAfterEmpty[0];
    expect(rev1).toBeDefined();
    if (!rev1) return;
    expect(rev1.revisionNumber).toBe(1);
    expect([...rev1.editorAccountIds].sort()).toEqual([alice.accountId, bob.accountId].sort());
    expect(rev1.editorNames).toEqual({
      [alice.accountId]: "Alice",
      [bob.accountId]: "Bob",
    });

    const rev1Detail = await getCollabRevision({ ...revApiOpts, revisionId: rev1.id });
    expect(rev1Detail.markdown).toContain("Version one by Alice");
    expect(rev1Detail.markdown).toContain("Version one by Bob");
    expect(rev1Detail.editorNames).toEqual({
      [alice.accountId]: "Alice",
      [bob.accountId]: "Bob",
    });

    // 3. Reconnect and edit while STAYING connected -> idle DO alarm closes Description revision #2!
    const errorsA: CollabSessionError[] = [];
    const clientA2 = openCollabDocument({
      workspaceId: workspace.id,
      roomId,
      serviceOrigin: service.origin.origin,
      getToken: () => alice.sessionToken,
      persistence: false,
      onError: (err) => errorsA.push(err),
      connectWebSocket: createMiniflareCollabConnector(service),
    });
    try {
      await clientA2.synced;
      clientA2.setMarkdown("Version two edited while staying connected");

      // Wait for idle alarm (800ms in collab-host test worker) to close revision #2!
      await expect
        .poll(async () => (await listCollabRevisions(revApiOpts)).length, { timeout: 4_000 })
        .toBe(2);
      const revsAfterIdle = await listCollabRevisions(revApiOpts);
      expect(revsAfterIdle[0]?.revisionNumber).toBe(2);
      expect(revsAfterIdle[0]?.editorAccountIds).toEqual([alice.accountId]);

      // 4. Restore revision #1 -> live client reverts to rev1 text AND rev #3 is appended (rev1 & rev2 untouched)!
      const restored = await restoreCollabRevision({ ...revApiOpts, revisionId: rev1.id });
      expect(restored.revision.revisionNumber).toBe(3);
      expect(restored.markdown).toBe(rev1Detail.markdown);
      await expect.poll(() => clientA2.getMarkdown()).toBe(rev1Detail.markdown);

      const revsAfterRestore = await listCollabRevisions(revApiOpts);
      expect(revsAfterRestore.map((r) => r.revisionNumber)).toEqual([3, 2, 1]);
      expect((await getCollabRevision({ ...revApiOpts, revisionId: rev1.id })).markdown).toBe(
        rev1Detail.markdown,
      );

      // 5. Attempting an edit > 512 KB is rejected by server and client receives explicit reason!
      clientA2.appendParagraph("z".repeat(COLLAB_MAX_STATE_BYTES + 8 * 1024));
      await expect
        .poll(() => errorsA.find((e) => e.code === "size_limit_exceeded"), { timeout: 3_000 })
        .toMatchObject({
          code: "size_limit_exceeded",
          maxBytes: COLLAB_MAX_STATE_BYTES,
        });
    } finally {
      await clientA2.destroy();
      syncSession.close();
    }
  });

  it("keeps sigo-relay free of any collab Durable Object bindings or routes and mounts rooms on production sigo-server", async () => {
    const relayWranglerPath = fileURLToPath(
      new URL("../../relay/wrangler.jsonc", import.meta.url).href,
    );
    const relayWrangler = readFileSync(relayWranglerPath, "utf8");
    expect(relayWrangler).not.toMatch(/CollabRoom|COLLAB_ROOM|WorkspaceStore|WORKSPACE_STORE/);

    // Boot the default production sigo-server + sigo-relay bundle (NOT collabHost).
    const service = await startService();
    activeService = service;
    const d1 = await service.d1();
    const owner = await createTestAccount(d1, { name: "Owner", email: "owner@example.com" });
    const workspace = await createWorkspaceViaApi(service, owner.sessionToken, {
      name: "Prod",
      key: "PRD",
    });

    const roomPath = collabRoomPath(workspace.id, formatTaskDescriptionRoomId("task-1"));
    // sigo-relay never handles Workspace room routes.
    const relayResponse = await service.relayFetch(roomPath, {
      headers: { Authorization: `Bearer ${owner.sessionToken}` },
    });
    expect(relayResponse.status).toBe(404);

    // Production sigo-server rejects unauthenticated WS upgrade with 401 and non-existent Task with 404.
    const unauthRes = await service.dispatchApi(roomPath, {
      headers: { Upgrade: "websocket" },
    });
    expect(unauthRes.status).toBe(401);

    const missingRes = await service.dispatchApi(roomPath, {
      headers: {
        Upgrade: "websocket",
        Authorization: `Bearer ${owner.sessionToken}`,
      },
    });
    expect(missingRes.status).toBe(404);

    // Production sigo-server wires createTasksWorkspaceModule() bodyAdapters to CollabRoom:
    // Bot/API markdown-sourced Tasks seed once, and CollabRoom edits write snapshots back to the tasks collection.
    const syncSession = openWorkspaceSyncSession({
      workspaceId: workspace.id,
      serviceOrigin: service.origin.origin,
      getToken: () => owner.sessionToken,
      collections: TASK_SYNC_COLLECTIONS,
      connectWebSocket: createMiniflareSyncConnector(service),
      fetch: createMiniflareFetch(service),
    });
    await syncSession.ready;

    const botTaskId = "task-prod-seeded-1";
    await syncSession.mutate({
      mutationId: "create-prod-seeded-1",
      type: CREATE_TASK_MUTATION,
      payload: {
        id: botTaskId,
        title: "Bot task in production WorkspaceStore",
        descriptionSource: "markdown",
        descriptionMarkdown: "# Production seed",
      },
    });

    const prodRoom = openCollabDocument({
      workspaceId: workspace.id,
      roomId: formatTaskDescriptionRoomId(botTaskId),
      serviceOrigin: service.origin.origin,
      getToken: () => owner.sessionToken,
      persistence: false,
      connectWebSocket: createMiniflareCollabConnector(service),
    });
    try {
      await prodRoom.synced;
      await expect.poll(() => prodRoom.getMarkdown()).toBe("# Production seed");

      prodRoom.appendParagraph("Edited through wired bodyAdapter");
      const tasksCollection = syncSession.getCollection(tasksCollectionDescriptor);
      await expect
        .poll(() => tasksCollection.get(botTaskId)?.descriptionMarkdown, { timeout: 5_000 })
        .toContain("Edited through wired bodyAdapter");
    } finally {
      await prodRoom.destroy();
      syncSession.close();
    }
  });

  it("tracks open rooms so closed/idle rooms are not woken on member removal or role change, while still purged on delete, and pre-checks D1 before instantiating DOs", async () => {
    const service = await startService({ collabHost: true });
    activeService = service;
    const d1 = await service.d1();

    const owner = await createTestAccount(d1, { name: "Owner", email: "owner-open@example.com" });
    const member = await createTestAccount(d1, {
      name: "Departing",
      email: "member-open@example.com",
    });
    const workspace = await createWorkspaceViaApi(service, owner.sessionToken, {
      name: "OpenTracking",
      key: "OPN",
    });
    await joinMemberViaInviteLink(
      service,
      owner.sessionToken,
      member.sessionToken,
      workspace.id,
      "member",
    );

    // 1. D1 pre-check: forged/nonexistent workspaceId on WS, revision HTTP, and attachment routes
    // returns 404 immediately WITHOUT instantiating WorkspaceStore or CollabRoom DOs.
    const forgedWorkspaceId = "ws-forged-does-not-exist";
    const forgedRoomId = formatTaskDescriptionRoomId("task-forged-1");
    const forgedWsRes = await service.dispatchApi(collabRoomPath(forgedWorkspaceId, forgedRoomId), {
      headers: {
        Upgrade: "websocket",
        "Sec-WebSocket-Protocol": `${COLLAB_ROOM_PROTOCOL}, ${owner.sessionToken}`,
      },
    });
    expect(forgedWsRes.status).toBe(404);

    const forgedListRes = await service.fetch(
      `${collabRoomPath(forgedWorkspaceId, forgedRoomId)}/revisions`,
      { headers: { Authorization: `Bearer ${owner.sessionToken}` } },
    );
    expect(forgedListRes.status).toBe(404);

    const forgedGetRes = await service.fetch(
      `${collabRoomPath(forgedWorkspaceId, forgedRoomId)}/revisions/rev-1`,
      { headers: { Authorization: `Bearer ${owner.sessionToken}` } },
    );
    expect(forgedGetRes.status).toBe(404);

    const forgedRestoreRes = await service.fetch(
      `${collabRoomPath(forgedWorkspaceId, forgedRoomId)}/revisions/rev-1/restore`,
      { method: "POST", headers: { Authorization: `Bearer ${owner.sessionToken}` } },
    );
    expect(forgedRestoreRes.status).toBe(404);

    const forgedAttachRes = await service.dispatchApi(
      `/v1/workspaces/${forgedWorkspaceId}/attachments`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${owner.sessionToken}`,
          "Content-Type": "image/png",
        },
        body: new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
      },
    );
    expect(forgedAttachRes.status).toBe(404);

    const lookupsAfterForged = (await (await service.fetch("/__test/do-lookups")).json()) as {
      workspaceStore: string[];
      collabRoom: string[];
    };
    expect(lookupsAfterForged.workspaceStore).not.toContain(forgedWorkspaceId);
    expect(
      lookupsAfterForged.collabRoom.some((name) => name.startsWith(`${forgedWorkspaceId}/`)),
    ).toBe(false);

    // 2. Open-room tracking: create two tasks, open both, close taskClosed, leave taskOpen connected.
    const syncSession = openWorkspaceSyncSession({
      workspaceId: workspace.id,
      serviceOrigin: service.origin.origin,
      getToken: () => owner.sessionToken,
      collections: [testTasksCollection],
      connectWebSocket: createMiniflareSyncConnector(service),
      fetch: createMiniflareFetch(service),
    });
    await syncSession.ready;

    const closedTaskId = "task-idle-room";
    const openTaskId = "task-open-room";
    const closedRoomId = formatTaskDescriptionRoomId(closedTaskId);
    const openRoomId = formatTaskDescriptionRoomId(openTaskId);

    await syncSession.mutate({
      mutationId: "create-idle",
      type: "collab_test.create",
      payload: { id: closedTaskId, title: "Idle room task" },
    });
    await syncSession.mutate({
      mutationId: "create-open",
      type: "collab_test.create",
      payload: { id: openTaskId, title: "Open room task" },
    });

    const closedClient = openCollabDocument({
      workspaceId: workspace.id,
      roomId: closedRoomId,
      serviceOrigin: service.origin.origin,
      getToken: () => member.sessionToken,
      persistence: false,
      connectWebSocket: createMiniflareCollabConnector(service),
    });
    await closedClient.synced;
    closedClient.appendParagraph("Written before going idle");
    await expect.poll(() => roomHasStoredState(service, workspace.id, closedRoomId)).toBe(true);
    await closedClient.destroy();

    // Wait for ws_rooms to reflect closedRoomId is no longer open.
    await expect
      .poll(async () => {
        const res = await service.fetch(
          `/__test/list-rooms?workspaceId=${encodeURIComponent(workspace.id)}&openOnly=1`,
        );
        const body = (await res.json()) as { rooms: Array<{ roomId: string }> };
        return body.rooms.map((r) => r.roomId);
      })
      .toEqual([]);

    const openClient = openCollabDocument({
      workspaceId: workspace.id,
      roomId: openRoomId,
      serviceOrigin: service.origin.origin,
      getToken: () => member.sessionToken,
      persistence: false,
      connectWebSocket: createMiniflareCollabConnector(service),
    });
    try {
      await openClient.synced;

      await expect
        .poll(async () => {
          const res = await service.fetch(
            `/__test/list-rooms?workspaceId=${encodeURIComponent(workspace.id)}&openOnly=1`,
          );
          const body = (await res.json()) as { rooms: Array<{ roomId: string }> };
          return body.rooms.map((r) => r.roomId);
        })
        .toEqual([openRoomId]);

      const readRpcCount = async (roomId: string): Promise<number> => {
        const res = await service.fetch(
          `/__test/room-rpc-count?workspaceId=${encodeURIComponent(workspace.id)}&roomId=${encodeURIComponent(roomId)}`,
        );
        return ((await res.json()) as { count: number }).count;
      };

      // Demote member -> guest: ONLY openRoomId receives updateMemberRole; closedRoomId is untouched (count stays 0).
      const roleRes = await service.fetch(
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
      expect(roleRes.status).toBe(200);
      await expect.poll(() => openClient.isReadOnly()).toBe(true);
      expect(await readRpcCount(openRoomId)).toBe(1);
      expect(await readRpcCount(closedRoomId)).toBe(0);

      // Remove member: ONLY openRoomId receives disconnectMember; closedRoomId is STILL untouched (count stays 0).
      const removeRes = await service.fetch(
        `/v1/workspaces/${workspace.id}/members/${member.accountId}`,
        {
          method: "DELETE",
          headers: { Authorization: `Bearer ${owner.sessionToken}` },
        },
      );
      expect(removeRes.status).toBe(200);
      await expect.poll(() => openClient.getStatus()).toBe("revoked");
      expect(await readRpcCount(openRoomId)).toBe(2);
      expect(await readRpcCount(closedRoomId)).toBe(0);

      // Even after the member departed, the closed revision on closedRoomId still preserves their display name!
      const closedRevs = await listCollabRevisions({
        serviceOrigin: service.origin.origin,
        workspaceId: workspace.id,
        roomId: closedRoomId,
        getToken: () => owner.sessionToken,
        fetch: createMiniflareFetch(service),
      });
      expect(closedRevs).toHaveLength(1);
      expect(closedRevs[0]?.editorNames).toEqual({ [member.accountId]: "Departing" });

      // Purge the closed task -> closedRoomId IS still purged because onEntityPurged queries ALL registered rooms!
      expect(await roomHasStoredState(service, workspace.id, closedRoomId)).toBe(true);
      await syncSession.mutate({
        mutationId: "purge-idle",
        type: "collab_test.purge",
        payload: { id: closedTaskId },
      });
      expect(await roomHasStoredState(service, workspace.id, closedRoomId)).toBe(false);
    } finally {
      await openClient.destroy();
      syncSession.close();
    }
  });
});
