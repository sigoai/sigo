// Seam 1: built sigo-server + real Durable Object SQLite (WorkspaceStore + CollabRoom) + real D1 + real R2
// in Miniflare, covering SIGO-794 live Document soft-delete read-only -> restore writable without reload,
// 30-day Document purge (rows + room storage), and `collab_attachment_refs` weekly 30-day mark-and-sweep.
import "fake-indexeddb/auto";
import {
  clearAllCollabStorage,
  openCollabDocument,
  type CollabSessionError,
} from "@sigo/collab/client";
import {
  COLLAB_ATTACHMENT_RETENTION_MS,
  COLLAB_ATTACHMENT_SWEEP_INTERVAL_MS,
  formatDocumentBodyRoomId,
  workspaceAttachmentR2Key,
  workspaceAttachmentUploadPath,
  workspaceAttachmentUploadResponseSchema,
} from "@sigo/collab/schema";
import { DOCUMENT_SYNC_COLLECTIONS, documentsCollectionDescriptor } from "@sigo/documents/client";
import {
  CREATE_DOCUMENT_MUTATION,
  DELETE_DOCUMENT_MUTATION,
  DOCUMENT_RESTORE_WINDOW_MS,
  RESTORE_DOCUMENT_MUTATION,
  createDocumentId,
} from "@sigo/documents/contract";
import { openWorkspaceSyncSession } from "@sigo/workspaces/client";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";

import { createTestAccount } from "./accounts.ts";
import {
  createMiniflareCollabConnector,
  createMiniflareFetch,
  createMiniflareSyncConnector,
  createWorkspaceViaApi,
  joinMemberViaInviteLink,
  roomHasStoredState,
} from "./collab-room-helpers.ts";
import { startService, type TestService } from "./service.ts";

const SAMPLE_PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
  0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
  0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
  0x42, 0x60, 0x82,
]);

let activeService: TestService | undefined;

afterEach(async () => {
  await activeService?.dispose();
  activeService = undefined;
  await clearAllCollabStorage();
});

describe("Document soft-delete room lifecycle, 30-day purge, and attachment sweep (SIGO-794)", () => {
  it("switches open parent & child Document rooms to read-only on soft-delete without 4404, restores writeability seamlessly (keeping Guest read-only), and purges storage after 30 days", async () => {
    const service = await startService({ collabHost: true });
    activeService = service;
    const d1 = await service.d1();

    const owner = await createTestAccount(d1, { name: "Leen", email: "leen-doc@example.com" });
    const member = await createTestAccount(d1, { name: "Mei", email: "mei-doc@example.com" });
    const guest = await createTestAccount(d1, { name: "Guest", email: "guest-doc@example.com" });
    const workspace = await createWorkspaceViaApi(service, owner.sessionToken, {
      name: "Payments",
      key: "PAY",
    });
    await joinMemberViaInviteLink(service, owner.sessionToken, member.sessionToken, workspace.id);
    await joinMemberViaInviteLink(
      service,
      owner.sessionToken,
      guest.sessionToken,
      workspace.id,
      "guest",
    );

    const sync = openWorkspaceSyncSession({
      workspaceId: workspace.id,
      serviceOrigin: service.origin.origin,
      getToken: () => owner.sessionToken,
      collections: DOCUMENT_SYNC_COLLECTIONS,
      connectWebSocket: createMiniflareSyncConnector(service),
      fetch: createMiniflareFetch(service),
    });
    await sync.ready;

    const parentId = createDocumentId();
    const childId = createDocumentId();
    await sync.mutate({
      mutationId: crypto.randomUUID(),
      type: CREATE_DOCUMENT_MUTATION,
      payload: { id: parentId, title: "Q4 launch" },
    });
    await sync.mutate({
      mutationId: crypto.randomUUID(),
      type: CREATE_DOCUMENT_MUTATION,
      payload: { id: childId, title: "Release checklist", parentId },
    });

    const parentRoomId = formatDocumentBodyRoomId(parentId);
    const childRoomId = formatDocumentBodyRoomId(childId);

    const parentMemberErrors: CollabSessionError[] = [];
    const childMemberErrors: CollabSessionError[] = [];
    const guestErrors: CollabSessionError[] = [];

    const parentOwner = openCollabDocument({
      workspaceId: workspace.id,
      roomId: parentRoomId,
      serviceOrigin: service.origin.origin,
      getToken: () => owner.sessionToken,
      persistence: false,
      connectWebSocket: createMiniflareCollabConnector(service),
    });
    const parentMember = openCollabDocument({
      workspaceId: workspace.id,
      roomId: parentRoomId,
      serviceOrigin: service.origin.origin,
      getToken: () => member.sessionToken,
      persistence: false,
      onError: (err) => parentMemberErrors.push(err),
      connectWebSocket: createMiniflareCollabConnector(service),
    });
    const childMember = openCollabDocument({
      workspaceId: workspace.id,
      roomId: childRoomId,
      serviceOrigin: service.origin.origin,
      getToken: () => member.sessionToken,
      persistence: false,
      onError: (err) => childMemberErrors.push(err),
      connectWebSocket: createMiniflareCollabConnector(service),
    });
    const childGuest = openCollabDocument({
      workspaceId: workspace.id,
      roomId: childRoomId,
      serviceOrigin: service.origin.origin,
      getToken: () => guest.sessionToken,
      persistence: false,
      onError: (err) => guestErrors.push(err),
      connectWebSocket: createMiniflareCollabConnector(service),
    });

    try {
      await Promise.all([
        parentOwner.synced,
        parentMember.synced,
        childMember.synced,
        childGuest.synced,
      ]);

      parentOwner.appendParagraph("Initial parent body");
      childMember.appendParagraph("Initial child body");
      await expect.poll(() => parentMember.getMarkdown()).toContain("Initial parent body");
      await expect.poll(() => childGuest.getMarkdown()).toContain("Initial child body");

      // 1. Soft-delete parent Document -> BOTH parent & child rooms switch to read-only WITHOUT 4404 close!
      await sync.mutate({
        mutationId: crypto.randomUUID(),
        type: DELETE_DOCUMENT_MUTATION,
        payload: { id: parentId },
      });

      await expect.poll(() => parentMember.isReadOnly()).toBe(true);
      await expect.poll(() => childMember.isReadOnly()).toBe(true);
      expect(parentMember.getReadOnlyReason()).toBe("deleted");
      expect(childMember.getReadOnlyReason()).toBe("deleted");
      expect(parentMember.getStatus()).toBe("synced");
      expect(childMember.getStatus()).toBe("synced");

      // Incoming edits while soft-deleted are rejected with `read_only` and NEVER reach peers!
      parentMember.appendParagraph("Blocked while deleted parent");
      childMember.appendParagraph("Blocked while deleted child");
      await expect.poll(() => parentMemberErrors.some((e) => e.code === "read_only")).toBe(true);
      await expect.poll(() => childMemberErrors.some((e) => e.code === "read_only")).toBe(true);
      await new Promise((resolve) => setTimeout(resolve, 150));
      expect(parentOwner.getMarkdown()).not.toContain("Blocked while deleted parent");
      expect(childGuest.getMarkdown()).not.toContain("Blocked while deleted child");

      // 2. Restore parent Document -> Member sockets seamlessly resume writable WITHOUT reconnecting, Guest STAYS read-only!
      await sync.mutate({
        mutationId: crypto.randomUUID(),
        type: RESTORE_DOCUMENT_MUTATION,
        payload: { id: parentId },
      });

      await expect.poll(() => parentMember.isReadOnly()).toBe(false);
      await expect.poll(() => childMember.isReadOnly()).toBe(false);
      await expect.poll(() => childGuest.isReadOnly()).toBe(true);
      expect(parentMember.getStatus()).toBe("synced");
      expect(childMember.getStatus()).toBe("synced");

      // Member writes on BOTH parent and child immediately sync live to peers without reconnecting!
      parentMember.appendParagraph("Resumed parent edit after undo");
      childMember.appendParagraph("Resumed child edit after undo");
      await expect
        .poll(() => parentOwner.getMarkdown())
        .toContain("Resumed parent edit after undo");
      await expect.poll(() => childGuest.getMarkdown()).toContain("Resumed child edit after undo");

      // Guest STILL cannot write after restore!
      childGuest.appendParagraph("Guest edit after restore");
      await expect.poll(() => guestErrors.some((e) => e.code === "read_only")).toBe(true);
      await new Promise((resolve) => setTimeout(resolve, 150));
      expect(childMember.getMarkdown()).not.toContain("Guest edit after restore");

      // 3. Soft-delete again + advance 30 days -> permanent purge closes sockets with 4404 (`room_purged`),
      //    erases CollabRoom DO storage, unregisters ws_rooms, and deletes rows from `documents`!
      await sync.mutate({
        mutationId: crypto.randomUUID(),
        type: DELETE_DOCUMENT_MUTATION,
        payload: { id: parentId },
      });
      await expect.poll(() => parentMember.isReadOnly()).toBe(true);

      const advanceRes = await service.fetch(
        `/__test/advance-alarm?workspaceId=${encodeURIComponent(workspace.id)}&ms=${String(DOCUMENT_RESTORE_WINDOW_MS)}`,
        { method: "POST" },
      );
      expect(advanceRes.status).toBe(200);

      await expect.poll(() => parentMember.getStatus()).toBe("revoked");
      await expect.poll(() => childMember.getStatus()).toBe("revoked");
      expect(await roomHasStoredState(service, workspace.id, parentRoomId)).toBe(false);
      expect(await roomHasStoredState(service, workspace.id, childRoomId)).toBe(false);
      await expect
        .poll(() => sync.getCollection(documentsCollectionDescriptor).get(parentId))
        .toBeUndefined();
      await expect
        .poll(() => sync.getCollection(documentsCollectionDescriptor).get(childId))
        .toBeUndefined();

      const roomsRes = await service.fetch(
        `/__test/list-rooms?workspaceId=${encodeURIComponent(workspace.id)}`,
      );
      const listedRooms = z
        .object({ rooms: z.array(z.object({ roomId: z.string() })) })
        .parse(await roomsRes.json()).rooms;
      expect(listedRooms).toEqual([]);
    } finally {
      await parentOwner.destroy();
      await parentMember.destroy();
      await childMember.destroy();
      await childGuest.destroy();
      sync.close();
    }
  });

  it("registers uploaded attachments in collab_attachment_refs, syncs BodySettled refs, and sweeps only 30-day unreferenced R2 objects", async () => {
    const service = await startService({ collabHost: true });
    activeService = service;
    const d1 = await service.d1();

    const owner = await createTestAccount(d1, { name: "Leen", email: "leen-att@example.com" });
    const workspace = await createWorkspaceViaApi(service, owner.sessionToken, {
      name: "Attachments",
      key: "ATT",
    });

    const uploadImage = async (filename: string) => {
      const res = await service.dispatchApi(workspaceAttachmentUploadPath(workspace.id), {
        method: "POST",
        headers: {
          Authorization: `Bearer ${owner.sessionToken}`,
          "Content-Type": "image/png",
          "Content-Length": String(SAMPLE_PNG.length),
          "X-Filename": filename,
        },
        body: SAMPLE_PNG,
      });
      expect(res.status).toBe(201);
      return workspaceAttachmentUploadResponseSchema.parse(await res.json());
    };

    const advanceAlarm = async (ms: number) => {
      const res = await service.fetch(
        `/__test/advance-alarm?workspaceId=${encodeURIComponent(workspace.id)}&ms=${String(ms)}`,
        { method: "POST" },
      );
      expect(res.status).toBe(200);
    };

    const sync = openWorkspaceSyncSession({
      workspaceId: workspace.id,
      serviceOrigin: service.origin.origin,
      getToken: () => owner.sessionToken,
      collections: DOCUMENT_SYNC_COLLECTIONS,
      connectWebSocket: createMiniflareSyncConnector(service),
      fetch: createMiniflareFetch(service),
    });
    await sync.ready;

    const docId = createDocumentId();
    await sync.mutate({
      mutationId: crypto.randomUUID(),
      type: CREATE_DOCUMENT_MUTATION,
      payload: { id: docId, title: "Diagrams" },
    });

    // Upload two attachments: `kept` will be inserted into the Document; `orphan` is never referenced.
    const kept = await uploadImage("kept.png");
    const orphan = await uploadImage("orphan.png");

    const client = openCollabDocument({
      workspaceId: workspace.id,
      roomId: formatDocumentBodyRoomId(docId),
      serviceOrigin: service.origin.origin,
      getToken: () => owner.sessionToken,
      persistence: false,
      connectWebSocket: createMiniflareCollabConnector(service),
    });
    try {
      await client.synced;
      client.setMarkdown(`![kept](${kept.url})`);
      // Wait for BodySettled (150ms in collab-host) + revision close (800ms).
      await new Promise((resolve) => setTimeout(resolve, 1_000));

      const bucket = await service.r2();
      expect(await bucket.get(workspaceAttachmentR2Key(workspace.id, kept.id))).not.toBeNull();
      expect(await bucket.get(workspaceAttachmentR2Key(workspace.id, orphan.id))).not.toBeNull();

      // Week 1 sweep: marks `orphan` as unreferenced (does NOT delete yet); `kept` stays referenced.
      await advanceAlarm(COLLAB_ATTACHMENT_SWEEP_INTERVAL_MS);
      expect(await bucket.get(workspaceAttachmentR2Key(workspace.id, orphan.id))).not.toBeNull();
      expect(await bucket.get(workspaceAttachmentR2Key(workspace.id, kept.id))).not.toBeNull();

      // Upload a brand-new image right before a sweep (within grace period): MUST survive!
      const fresh = await uploadImage("fresh.png");
      expect(await bucket.get(workspaceAttachmentR2Key(workspace.id, fresh.id))).not.toBeNull();

      // Advance 21 days (still < 30 days after orphan was marked unreferenced): orphan still survives!
      await advanceAlarm(3 * COLLAB_ATTACHMENT_SWEEP_INTERVAL_MS);
      expect(await bucket.get(workspaceAttachmentR2Key(workspace.id, orphan.id))).not.toBeNull();

      // Advance another 14 days (>= 30 days after orphan was marked unreferenced):
      // `orphan` is swept from R2; `kept` (live body + revision) is STILL intact in R2!
      await advanceAlarm(2 * COLLAB_ATTACHMENT_SWEEP_INTERVAL_MS);
      expect(await bucket.get(workspaceAttachmentR2Key(workspace.id, orphan.id))).toBeNull();
      expect(await bucket.get(workspaceAttachmentR2Key(workspace.id, kept.id))).not.toBeNull();

      // Sanity check retention constant.
      expect(COLLAB_ATTACHMENT_RETENTION_MS).toBe(30 * 24 * 60 * 60 * 1000);
    } finally {
      await client.destroy();
      sync.close();
    }
  });
});
