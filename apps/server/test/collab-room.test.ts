// Seam 1: built sigo-server + real Durable Object SQLite (WorkspaceStore + CollabRoom) + real D1 + real R2
// in Miniflare, driven exclusively through `@sigo/collab/client`, `@sigo/workspaces/client`, and public HTTP/WS APIs.
import "fake-indexeddb/auto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  clearAllCollabStorage,
  createIndexedDbCollabPersistence,
  openCollabDocument,
  type CollabSessionError,
} from "@sigo/collab/client";
import {
  COLLAB_ROOM_PROTOCOL,
  collabRoomPath,
  formatCollabRoomObjectName,
  formatProjectBriefRoomId,
  formatTaskDescriptionRoomId,
} from "@sigo/collab/schema";
import { openWorkspaceSyncSession, projectsCollectionDescriptor } from "@sigo/workspaces/client";
import {
  CREATE_PROJECT_MUTATION,
  DELETE_PROJECT_MUTATION,
  RESTORE_PROJECT_MUTATION,
} from "@sigo/workspaces/contract";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";

import { createTestAccount, seedSigningKey, signWithTestKey } from "./accounts.ts";
import {
  createMiniflareCollabConnector,
  createMiniflareFetch,
  createMiniflareSyncConnector,
  createWorkspaceViaApi,
  joinMemberViaInviteLink,
  roomHasStoredState,
  testTasksCollection,
} from "./collab-room-helpers.ts";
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
      expect(clientA.getBlockIds()).toEqual(clientB.getBlockIds());
      expect(clientA.getBlockIds().length).toBeGreaterThanOrEqual(2);
      expect(new Set(clientA.getBlockIds()).size).toBe(clientA.getBlockIds().length);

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

  it("migrates legacy CollabRoom bodies missing blockId exactly once on load and preserves blockIds across Worker restarts", async () => {
    const persistRoot = mkdtempSync(join(tmpdir(), "sigo-collab-blockid-migration-"));
    tempDirs.push(persistRoot);
    const service = await startService({ collabHost: true, persistRoot });
    activeService = service;
    const d1 = await service.d1();

    const alice = await createTestAccount(d1, { name: "Alice", email: "alice-mig@example.com" });
    const workspace = await createWorkspaceViaApi(service, alice.sessionToken, {
      name: "Migration",
      key: "MIG",
    });

    const syncSession = openWorkspaceSyncSession({
      workspaceId: workspace.id,
      serviceOrigin: service.origin.origin,
      getToken: () => alice.sessionToken,
      collections: [testTasksCollection],
      connectWebSocket: createMiniflareSyncConnector(service),
      fetch: createMiniflareFetch(service),
    });
    await syncSession.ready;

    const taskId = "task-legacy-blockid-1";
    await syncSession.mutate({
      mutationId: "create-legacy-task",
      type: "collab_test.create",
      payload: { id: taskId, title: "Legacy body" },
    });
    syncSession.close();

    const roomId = formatTaskDescriptionRoomId(taskId);
    // Encoded legacy v1 Yjs snapshot (h2 "Legacy brief" + paragraph "Existing content before blockId", no blockId attrs).
    const legacySnapshotBase64 =
      "AQcqAAcBB2RlZmF1bHQDB2hlYWRpbmcHACoABgQAKgEMTGVnYWN5IGJyaWVmKAAqAAVsZXZlbAF9AocqAAMJcGFyYWdyYXBoBwAqDwYEACoQH0V4aXN0aW5nIGNvbnRlbnQgYmVmb3JlIGJsb2NrSWQA";
    const seedRes = await service.fetch(
      `/__test/seed-legacy-room?workspaceId=${encodeURIComponent(workspace.id)}&roomId=${encodeURIComponent(roomId)}`,
      { method: "POST", body: legacySnapshotBase64 },
    );
    expect(seedRes.status).toBe(200);

    // Restart so CollabRoom runs a fresh onLoad() against the seeded legacy SQLite snapshot.
    await service.restart();

    const inspectMigration = async () => {
      const res = await service.fetch(
        `/__test/inspect-room-migration?workspaceId=${encodeURIComponent(workspace.id)}&roomId=${encodeURIComponent(roomId)}`,
      );
      expect(res.status).toBe(200);
      return z
        .object({ schemaVersion: z.string().nullable(), migrationLogCount: z.number().int() })
        .parse(await res.json());
    };

    const client1 = openCollabDocument({
      workspaceId: workspace.id,
      roomId,
      serviceOrigin: service.origin.origin,
      getToken: () => alice.sessionToken,
      persistence: false,
      connectWebSocket: createMiniflareCollabConnector(service),
    });
    let firstBlockIds: readonly string[] = [];
    try {
      await client1.synced;
      await expect
        .poll(() => client1.getMarkdown())
        .toBe("## Legacy brief\n\nExisting content before blockId");
      firstBlockIds = client1.getBlockIds();
      expect(firstBlockIds).toHaveLength(2);
      expect(new Set(firstBlockIds).size).toBe(2);
      expect(await inspectMigration()).toEqual({ schemaVersion: "2", migrationLogCount: 1 });
    } finally {
      await client1.destroy();
    }

    // Wait for the server room's onClose compaction to flush before forcing a Worker restart.
    await expect
      .poll(() => inspectMigration())
      .toEqual({ schemaVersion: "2", migrationLogCount: 0 });

    // Restart again: second onLoad() sees schema_version = 2 and does NOT re-migrate.
    await service.restart();

    const client2 = openCollabDocument({
      workspaceId: workspace.id,
      roomId,
      serviceOrigin: service.origin.origin,
      getToken: () => alice.sessionToken,
      persistence: false,
      connectWebSocket: createMiniflareCollabConnector(service),
    });
    try {
      await client2.synced;
      await expect
        .poll(() => client2.getMarkdown())
        .toBe("## Legacy brief\n\nExisting content before blockId");
      expect(client2.getBlockIds()).toEqual(firstBlockIds);
      expect(await inspectMigration()).toEqual({ schemaVersion: "2", migrationLogCount: 0 });
    } finally {
      await client2.destroy();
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
        origin: "sigo-app://web",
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

      const headers = {
        Authorization: `Bearer ${owner.sessionToken}`,
        Origin: service.webOrigin,
        "Content-Type": "application/json",
      };
      const path = `/v1/workspaces/${workspace.id}`;
      const remove = async () => {
        const current = await service.fetch(path, { headers });
        const { version } = z.object({ version: z.number() }).parse(await current.json());
        expect(
          (
            await service.fetch(path, {
              method: "DELETE",
              headers,
              body: JSON.stringify({ version }),
            })
          ).status,
        ).toBe(200);
      };
      const probe = (name: string, extra = "") =>
        service.fetch(`/__test/${name}?workspaceId=${workspace.id}${extra}`, { method: "POST" });
      await remove();
      expect((await probe("lose-restore")).status).toBe(200);
      expect((await service.fetch(`${path}/restore`, { method: "POST", headers })).status).toBe(
        200,
      );
      expect((await probe("advance-alarm", "&ms=604801000")).status).toBe(200);
      expect(await roomHasStoredState(service, workspace.id, room2)).toBe(true);
      await remove();
      expect(
        (await probe("fail-next-room-purge", `&roomId=${encodeURIComponent(room2)}`)).status,
      ).toBe(200);
      const deleteAccount = () =>
        service.fetch("/api/auth/delete-user", { method: "POST", headers, body: "{}" });
      expect((await deleteAccount()).status).toBe(500);
      expect(await roomHasStoredState(service, workspace.id, room2)).toBe(true);
      const worker = await service.miniflare.getWorker();
      expect((await worker.scheduled({ cron: "*/5 * * * *" })).outcome).toBe("ok");
      expect(await roomHasStoredState(service, workspace.id, room2)).toBe(false);
      expect((await probe("replay-roster")).status).toBe(409);
      expect((await deleteAccount()).status).toBe(200);
      await c2.destroy();
    } finally {
      await ownerClient.destroy();
      await guestClient.destroy();
      await memberClient.destroy();
      await memberPersistence.clearAll();
      syncSession.close();
    }
  });
});
