// Seam 1: built sigo-server + real Durable Object SQLite (WorkspaceStore + CollabRoom) + real D1 + real R2
// in Miniflare, driven exclusively through `@sigo/collab/client`, `@sigo/workspaces/client`, and public HTTP/WS APIs.
import "fake-indexeddb/auto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import {
  clearAllCollabStorage,
  getCollabRevision,
  listCollabRevisions,
  nameCollabRevision,
  openCollabDocument,
  restoreCollabRevision,
  type CollabSessionError,
} from "@sigo/collab/client";
import {
  COLLAB_MAX_STATE_BYTES,
  COLLAB_ROOM_PROTOCOL,
  collabRoomPath,
  formatTaskDescriptionRoomId,
} from "@sigo/collab/schema";
import { TASK_SYNC_COLLECTIONS, tasksCollectionDescriptor } from "@sigo/tasks/client";
import { CREATE_TASK_MUTATION, UPDATE_TASK_MUTATION } from "@sigo/tasks/contract";
import { openWorkspaceSyncSession } from "@sigo/workspaces/client";
import { afterEach, describe, expect, it } from "vitest";

import { createTestAccount } from "./accounts.ts";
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

afterEach(async () => {
  await activeService?.dispose();
  activeService = undefined;
  await clearAllCollabStorage();
});

describe("CollabRoom lifecycle, seeding, revisions, and deployment (Seam 1)", () => {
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
      const history = await listCollabRevisions({
        workspaceId: workspace.id,
        roomId: botRoomId,
        serviceOrigin: service.origin.origin,
        getToken: () => alice.sessionToken,
        fetch: createMiniflareFetch(service),
      });
      expect(history.revisions).toMatchObject([{ revisionNumber: 1, cause: "start" }]);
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

  it("closes continuous edits and sweeps old R2 versions without changing live content or recent restores", async () => {
    const service = await startService({ collabHost: true });
    activeService = service;
    const d1 = await service.d1();

    const alice = await createTestAccount(d1, { name: "Alice", email: "alice@example.com" });
    const workspace = await createWorkspaceViaApi(service, alice.sessionToken, {
      name: "Revisions",
      key: "REV",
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

    const minute = 60_000;
    const day = 1440 * minute;
    const start = Math.ceil(Date.now() / day) * day;
    const tick = async (elapsed: number) => {
      const response = await service.fetch(
        `/__test/tick?workspaceId=${workspace.id}&roomId=${encodeURIComponent(roomId)}&now=${start + elapsed}`,
        { method: "POST" },
      );
      expect(response.status).toBe(200);
      return response.json();
    };
    const open = () =>
      openCollabDocument({
        ...revApiOpts,
        persistence: false,
        connectWebSocket: createMiniflareCollabConnector(service),
      });
    const writer = open();
    const reader = open();
    const history = async () => (await listCollabRevisions(revApiOpts)).revisions;
    const edit = async (text: string) => {
      writer.setMarkdown(text);
      await expect.poll(() => reader.getMarkdown(), { interval: 10 }).toBe(text);
    };
    try {
      await Promise.all([writer.synced, reader.synced]);
      let written = 0;
      let read = 0;
      writer.subscribeRevisions(() => written++);
      reader.subscribeRevisions(() => read++);
      expect(await tick(0)).toEqual({ nextSweep: null });
      for (let i = 0; i < 30; i += 4) {
        await tick(i * minute);
        await edit("Draft " + i);
      }
      await edit("x".repeat(34_000));
      await tick(30 * minute - 1);
      expect(await history()).toHaveLength(0);
      const due = day + 30 * minute;
      expect(await tick(30 * minute)).toEqual({ nextSweep: start + due });
      await expect.poll(() => [written, read]).toEqual([1, 1]);
      const [first] = await history();
      if (!first) throw new Error("Missing continuous edit revision.");
      const key = `workspaces/${workspace.id}/revisions/${first.id}.json`;
      const bucket = await service.r2();
      expect(await bucket.head(key)).not.toBeNull();
      for (let i = 1; i <= 33; i++) {
        await edit("Checkpoint " + i);
        await tick((30 + 5 * i) * minute);
      }
      await tick(30 * day + 30 * minute);
      expect(await history()).toHaveLength(34);
      await edit("Recent");
      await tick(30 * day + 35 * minute);
      const [recent] = await history();
      if (!recent) throw new Error("Missing recent version.");
      await edit("Current");
      await tick(30 * day + 40 * minute);
      const cleanup = 31 * day + 30 * minute;
      expect(await tick(cleanup)).toEqual({ nextSweep: start + cleanup + 1000 });
      expect((await history()).map((r) => r.revisionNumber)).toEqual([36, 35, 34, 33]);
      await syncSession.mutate({
        mutationId: "between-batches",
        type: "collab_test.create",
        payload: { id: "another-task", title: "Created between batches" },
      });
      expect(await tick(cleanup + 1000)).toEqual({ nextSweep: start + cleanup + 1000 + day });
      expect((await history()).map((r) => r.revisionNumber)).toEqual([36, 35, 34]);
      expect(await bucket.head(key)).toBeNull();
      expect(reader.getMarkdown()).toBe("Current");
      const priorCount = read;
      await restoreCollabRevision({ ...revApiOpts, revisionId: recent.id });
      await expect.poll(() => reader.getMarkdown()).toBe("Recent");
      await expect.poll(() => written > priorCount && read > priorCount).toBe(true);
      const name = (revisionId: string | null, label: string) =>
        nameCollabRevision({ ...revApiOpts, revisionId, name: label });
      await expect(name(null, "x".repeat(81))).rejects.toMatchObject({ status: 400 });
      await edit("Before release");
      await name(null, "  Before   release ");
      const [named] = await history();
      expect(named).toMatchObject({ revisionNumber: 38, name: "Before release" });
      if (!named) throw new Error("Missing named revision.");
      await expect(
        getCollabRevision({ ...revApiOpts, revisionId: named.id }),
      ).resolves.toMatchObject({
        body: {
          content: [
            expect.objectContaining({ content: [{ type: "text", text: "Before release" }] }),
          ],
        },
      });
      await name(null, "Release");
      expect((await history())[0]).toMatchObject({ id: named.id, name: "Release" });
      await name(named.id, "   ");
      expect((await history())[0]?.name).toBeNull();
      const beforeName = read;
      await name(recent.id, "x".repeat(80));
      await expect.poll(() => written > beforeName && read > beforeName).toBe(true);
      expect((await history()).find((v) => v.id === recent.id)?.name).toBe("x".repeat(80));
    } finally {
      await writer.destroy();
      await reader.destroy();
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

    const path = `${collabRoomPath(workspace.id, roomId)}/revisions`;
    for (const suffix of ["", "/rev-1", "/rev-1/restore"]) {
      for (const version of [undefined, "2"]) {
        const refusal = await service.fetch(path + suffix, {
          method: suffix.endsWith("/restore") ? "POST" : "GET",
          headers: {
            Authorization: `Bearer ${alice.sessionToken}`,
            ...(version && { "Sigo-Collab-Contract": version }),
          },
        });
        expect(refusal.status).toBe(426);
        expect(await refusal.json()).toEqual({ type: "upgrade_required", requiredVersion: 1 });
      }
    }
    const preflight = await service.fetch(path, {
      method: "OPTIONS",
      headers: {
        Origin: "sigo-app://web",
        "Access-Control-Request-Method": "GET",
        "Access-Control-Request-Headers": "Sigo-Collab-Contract",
      },
    });
    expect(preflight.headers.get("Access-Control-Allow-Headers")?.toLowerCase()).toContain(
      "sigo-collab-contract",
    );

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

    const initialMarkdown = clientA.getMarkdown();
    // 2. Both leave (room empties) -> closes Description revision #1 listing BOTH Alice and Bob!
    await clientA.destroy();
    await clientB.destroy();

    await expect
      .poll(async () => (await listCollabRevisions(revApiOpts)).revisions.length, {
        timeout: 3_000,
      })
      .toBe(1);
    const revsAfterEmpty = await listCollabRevisions(revApiOpts);
    const rev1 = revsAfterEmpty.revisions[0];
    expect(rev1).toBeDefined();
    if (!rev1) return;
    expect(rev1.revisionNumber).toBe(1);
    expect(rev1.cause).toBe("edit");
    expect(rev1.editors).toHaveLength(2);
    expect(rev1.editors).toEqual(
      expect.arrayContaining([
        { kind: "member", accountId: alice.accountId, name: "Alice" },
        { kind: "member", accountId: bob.accountId, name: "Bob" },
      ]),
    );

    const rev1Detail = await getCollabRevision({ ...revApiOpts, revisionId: rev1.id });
    expect(rev1Detail).toMatchObject({
      ...rev1,
      title: null,
      body: {
        type: "doc",
        content: expect.arrayContaining([
          expect.objectContaining({
            type: "paragraph",
            content: [{ type: "text", text: "Version one by Alice" }],
          }),
          expect.objectContaining({
            type: "paragraph",
            content: [{ type: "text", text: "Version one by Bob" }],
          }),
        ]),
      },
    });
    await expect(listCollabRevisions({ ...revApiOpts, before: 0 })).rejects.toMatchObject({
      status: 400,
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
        .poll(async () => (await listCollabRevisions(revApiOpts)).revisions.length, {
          timeout: 4_000,
        })
        .toBe(2);
      const {
        revisions: [second],
      } = await listCollabRevisions(revApiOpts);
      expect(second).toMatchObject({
        revisionNumber: 2,
        editors: [{ kind: "member", accountId: alice.accountId, name: "Alice" }],
      });
      await expect(listCollabRevisions({ ...revApiOpts, before: 2 })).resolves.toEqual({
        revisions: [rev1],
        nextCursor: null,
      });

      // Restore the first revision, preserving both originals and the previous revision for Undo.
      const target = { ...revApiOpts, revisionId: rev1.id };
      await expect(
        restoreCollabRevision({ ...target, revisionId: "missing" }),
      ).rejects.toMatchObject({ status: 404 });
      const restored = await restoreCollabRevision(target);
      expect(restored).toMatchObject({
        revision: { revisionNumber: 3, cause: "restore", restoredFromId: rev1.id },
        undoRevisionId: second?.id,
      });
      await expect.poll(() => clientA2.getMarkdown()).toBe(initialMarkdown);
      await expect(restoreCollabRevision(target)).resolves.toEqual({
        revision: null,
        undoRevisionId: null,
      });
      const { revisions } = await listCollabRevisions(revApiOpts);
      expect(revisions.map((r) => r.revisionNumber)).toEqual([3, 2, 1]);
      await expect(getCollabRevision(target)).resolves.toEqual(rev1Detail);

      // Undo includes the edit that had not settled when the restore was requested.
      clientA2.appendParagraph("Pending before restore");
      await expect
        .poll(() => tasksCollection.get(taskId)?.descriptionMarkdown)
        .toContain("Pending before restore");
      const pending = await restoreCollabRevision(target);
      if (!pending.undoRevisionId) throw new Error("Missing Undo revision.");
      await expect.poll(() => clientA2.getMarkdown()).toBe(initialMarkdown);
      await restoreCollabRevision({ ...revApiOpts, revisionId: pending.undoRevisionId });
      await expect.poll(() => clientA2.getMarkdown()).toContain("Pending before restore");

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

      const edit = {
        mutationId: "edit-prod-description",
        type: UPDATE_TASK_MUTATION,
        payload: {
          id: botTaskId,
          expectedDescriptionMarkdown: "# Production seed",
          descriptionMarkdown: "New requirements",
        },
      };
      await syncSession.mutate(edit);
      await expect.poll(() => prodRoom.getMarkdown()).toBe("New requirements");
      prodRoom.appendParagraph("Edited through wired bodyAdapter");
      const tasksCollection = syncSession.getCollection(tasksCollectionDescriptor);
      await expect
        .poll(() => tasksCollection.get(botTaskId)?.descriptionMarkdown, { timeout: 5_000 })
        .toContain("Edited through wired bodyAdapter");
      await syncSession.mutate(edit);
      expect(prodRoom.getMarkdown()).toContain("Edited through wired bodyAdapter");
      await expect(
        syncSession.mutate({
          ...edit,
          mutationId: "stale-prod-description",
          payload: {
            ...edit.payload,
            title: "Too late",
            expectedDescriptionMarkdown: "New requirements",
          },
        }),
      ).rejects.toMatchObject({ code: "CONFLICT" });
      expect(tasksCollection.get(botTaskId)?.title).toBe("Bot task in production WorkspaceStore");
      expect(prodRoom.getMarkdown()).toContain("Edited through wired bodyAdapter");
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
    closedClient.appendParagraph("Written before going idle".repeat(1500));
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

      const guest = {
        serviceOrigin: service.origin.origin,
        workspaceId: workspace.id,
        roomId: closedRoomId,
        getToken: () => member.sessionToken,
        fetch: createMiniflareFetch(service),
      };
      const {
        revisions: [revision],
      } = await listCollabRevisions(guest);
      if (!revision) throw new Error("Expected a saved revision.");
      const guestTarget = { ...guest, revisionId: revision.id };
      const detail = await getCollabRevision(guestTarget);
      expect(detail).toMatchObject(revision);
      const bucket = await service.r2();
      const key = `workspaces/${workspace.id}/revisions/${revision.id}.json`;
      const overflow = await bucket.get(key);
      expect(overflow?.httpMetadata?.contentType).toBe("application/json");
      expect(await overflow?.json()).toEqual(detail.body);
      await expect(nameCollabRevision({ ...guestTarget, name: "Test" })).rejects.toMatchObject({
        status: 403,
      });
      await expect(restoreCollabRevision(guestTarget)).rejects.toMatchObject({ status: 403 });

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

      await expect(listCollabRevisions(guest)).rejects.toMatchObject({ status: 404 });
      await expect(getCollabRevision(guestTarget)).rejects.toMatchObject({ status: 404 });
      await expect(nameCollabRevision({ ...guestTarget, name: "Test" })).rejects.toMatchObject({
        status: 404,
      });
      await expect(restoreCollabRevision(guestTarget)).rejects.toMatchObject({ status: 404 });

      // Even after the member departed, the closed revision on closedRoomId still preserves their display name!
      const closedRevs = await listCollabRevisions({
        serviceOrigin: service.origin.origin,
        workspaceId: workspace.id,
        roomId: closedRoomId,
        getToken: () => owner.sessionToken,
        fetch: createMiniflareFetch(service),
      });
      expect(closedRevs.revisions).toHaveLength(1);
      expect(closedRevs.revisions[0]?.editors).toEqual([
        { kind: "member", accountId: member.accountId, name: "Departing" },
      ]);

      // Purge the closed task -> closedRoomId IS still purged because onEntityPurged queries ALL registered rooms!
      expect(await roomHasStoredState(service, workspace.id, closedRoomId)).toBe(true);
      await syncSession.mutate({
        mutationId: "purge-idle",
        type: "collab_test.purge",
        payload: { id: closedTaskId },
      });
      expect(await roomHasStoredState(service, workspace.id, closedRoomId)).toBe(false);
      expect(await bucket.get(key)).toBeNull();
    } finally {
      await openClient.destroy();
      syncSession.close();
    }
  });
});
