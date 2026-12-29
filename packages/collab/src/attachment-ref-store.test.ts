import { openNodeSqliteStore } from "@sigo/sqlite-store";
import { describe, expect, it } from "vitest";

import {
  COLLAB_ATTACHMENT_RETENTION_MS,
  COLLAB_ATTACHMENT_UPLOAD_GRACE_MS,
  extractWorkspaceAttachmentIds,
  workspaceAttachmentPath,
  workspaceAttachmentR2Key,
} from "./schema.ts";
import {
  CollabAttachmentRefStore,
  CollabRevisionStore,
  type CollabBlobStoragePort,
} from "./server.ts";

const DAY_MS = 24 * 60 * 60 * 1000;

function createMemoryBlobs(): CollabBlobStoragePort & { readonly entries: Map<string, string> } {
  const entries = new Map<string, string>();
  return {
    entries,
    put(key, value) {
      entries.set(key, value);
      return Promise.resolve();
    },
    get(key) {
      return Promise.resolve(entries.get(key) ?? null);
    },
    delete(key) {
      entries.delete(key);
      return Promise.resolve();
    },
  };
}

describe("CollabAttachmentRefStore registry and 30-day mark-and-sweep", () => {
  it("extracts workspace attachment IDs from markdown URLs", () => {
    const wsId = "ws-payments-1";
    const attA = "11111111-1111-4111-8111-111111111111";
    const attB = "22222222-2222-4222-8222-222222222222";
    const otherWsAtt = "33333333-3333-4333-8333-333333333333";
    const markdown = [
      `![first](${workspaceAttachmentPath(wsId, attA)})`,
      `![dup](https://api.sigo.test${workspaceAttachmentPath(wsId, attA)})`,
      `![second](${workspaceAttachmentPath(wsId, attB)})`,
      `![other](${workspaceAttachmentPath("ws-other", otherWsAtt)})`,
    ].join("\n\n");

    expect(extractWorkspaceAttachmentIds(markdown, wsId)).toEqual([attA, attB]);
  });

  it("protects newly uploaded un-settled attachments, live bodies, and retained revisions, and sweeps unreferenced attachments only after 30 days", async () => {
    const store = openNodeSqliteStore(":memory:");
    const blobs = createMemoryBlobs();
    const wsId = "ws-1";
    const t0 = 1_765_700_000_000;

    try {
      const revisions = new CollabRevisionStore(store, {
        blobStorage: blobs,
        r2ThresholdBytes: 256,
      });
      revisions.ensureMigrated(() => t0);

      const refs = new CollabAttachmentRefStore(store, {
        blobStorage: blobs,
        skipMigrations: true,
      });

      // Seed simplified live body tables mirroring WorkspaceStore (documents, tasks, projects).
      store.run(
        "CREATE TABLE document_contents (document_id TEXT PRIMARY KEY, markdown TEXT NOT NULL)",
      );
      store.run("CREATE TABLE tasks (id TEXT PRIMARY KEY, description_markdown TEXT NOT NULL)");
      store.run("CREATE TABLE projects (id TEXT PRIMARY KEY, brief_markdown TEXT NOT NULL)");

      const freshId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
      const docLiveId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
      const taskLiveId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
      const projectLiveId = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
      const revInlineId = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
      const revR2Id = "ffffffff-ffff-4fff-8fff-ffffffffffff";
      const orphanId = "99999999-9999-4999-8999-999999999999";

      const allIds = [
        freshId,
        docLiveId,
        taskLiveId,
        projectLiveId,
        revInlineId,
        revR2Id,
        orphanId,
      ];
      for (const id of allIds) {
        const key = workspaceAttachmentR2Key(wsId, id);
        await blobs.put(key, `bytes:${id}`);
        refs.registerUpload({ attachmentId: id, r2Key: key, uploadedAt: t0 });
      }

      // Live references across Document, Task, Project, and inline + R2-overflowed collab_revisions.
      store.run(
        "INSERT INTO document_contents (document_id, markdown) VALUES (?, ?)",
        "doc-1",
        `![doc](${workspaceAttachmentPath(wsId, docLiveId)})`,
      );
      store.run(
        "INSERT INTO tasks (id, description_markdown) VALUES (?, ?)",
        "task-1",
        `![task](${workspaceAttachmentPath(wsId, taskLiveId)})`,
      );
      store.run(
        "INSERT INTO projects (id, brief_markdown) VALUES (?, ?)",
        "proj-1",
        `![proj](${workspaceAttachmentPath(wsId, projectLiveId)})`,
      );
      await revisions.recordRevision({
        workspaceId: wsId,
        roomId: "document-body:doc-rev",
        entityType: "document",
        entityId: "doc-rev",
        cause: "edit",
        title: null,
        restoredFromId: null,
        restoredFromCreatedAt: null,
        body: {
          type: "doc",
          content: [
            {
              type: "image",
              attrs: { blockId: "image", src: workspaceAttachmentPath(wsId, revInlineId) },
            },
          ],
        },
        editorAccountIds: ["u1"],
        now: t0,
      });
      await revisions.recordRevision({
        workspaceId: wsId,
        roomId: "document-body:doc-rev-big",
        entityType: "document",
        entityId: "doc-rev-big",
        cause: "edit",
        title: null,
        restoredFromId: null,
        restoredFromCreatedAt: null,
        body: {
          type: "doc",
          content: [
            {
              type: "image",
              attrs: {
                blockId: "image",
                src: workspaceAttachmentPath(wsId, revR2Id),
                alt: "x".repeat(256),
              },
            },
          ],
        },
        editorAccountIds: ["u1"],
        now: t0,
      });

      // 1. Immediate sweep right after upload (within upload grace period): NOTHING is marked unreferenced or purged!
      const immediate = await refs.sweepUnreferenced({
        workspaceId: wsId,
        now: t0 + COLLAB_ATTACHMENT_UPLOAD_GRACE_MS - 1_000,
      });
      expect(immediate.markedUnreferenced).toBe(0);
      expect(immediate.purgedIds).toEqual([]);
      expect(blobs.entries.has(workspaceAttachmentR2Key(wsId, freshId))).toBe(true);
      expect(blobs.entries.has(workspaceAttachmentR2Key(wsId, orphanId))).toBe(true);

      // 2. Weekly sweep after grace period (day 7): ONLY `freshId` and `orphanId` are marked unreferenced; NOTHING purged yet!
      const day7 = t0 + 7 * DAY_MS;
      const week1 = await refs.sweepUnreferenced({ workspaceId: wsId, now: day7 });
      expect(week1.markedUnreferenced).toBe(2);
      expect(week1.purgedIds).toEqual([]);

      // Re-reference `freshId` via `BodySettled` -> `unreferenced_since` MUST clear!
      refs.syncEntityAttachmentRefs({
        entityType: "document",
        entityId: "doc-settled",
        attachmentIds: [freshId],
        now: day7 + 1_000,
      });
      expect(refs.getRef(freshId)?.unreferencedSince).toBeNull();

      // 3. Sweep at day 36 (29 days after orphan was marked unreferenced on day 7): still NOT purged!
      const day36 = day7 + 29 * DAY_MS;
      const before30 = await refs.sweepUnreferenced({ workspaceId: wsId, now: day36 });
      expect(before30.purgedIds).toEqual([]);
      expect(blobs.entries.has(workspaceAttachmentR2Key(wsId, orphanId))).toBe(true);

      // 4. Sweep at day 37 (30 days after orphan was marked unreferenced on day 7): ONLY `orphanId` is deleted from R2 + table!
      const day37 = day7 + COLLAB_ATTACHMENT_RETENTION_MS;
      const after30 = await refs.sweepUnreferenced({ workspaceId: wsId, now: day37 });
      expect(after30.purgedIds).toEqual([orphanId]);
      expect(blobs.entries.has(workspaceAttachmentR2Key(wsId, orphanId))).toBe(false);
      expect(refs.getRef(orphanId)).toBeNull();

      // Every live-body, settled-entity, inline-revision, and R2-revision attachment is STILL intact in R2!
      for (const keepId of [freshId, docLiveId, taskLiveId, projectLiveId, revInlineId, revR2Id]) {
        expect(blobs.entries.has(workspaceAttachmentR2Key(wsId, keepId))).toBe(true);
        expect(refs.getRef(keepId)?.unreferencedSince).toBeNull();
      }
    } finally {
      store.close();
    }
  });

  it("never marks unreferenced or deletes an attachment re-referenced concurrently during R2 get or delete", async () => {
    const store = openNodeSqliteStore(":memory:");
    const entries = new Map<string, string>();
    const wsId = "ws-race";
    const t0 = 1_765_700_000_000;
    const day7 = t0 + 7 * DAY_MS;
    const day37 = day7 + COLLAB_ATTACHMENT_RETENTION_MS;

    const racedDuringGetFreshId = "11111111-2222-4333-8444-555555555551";
    const racedDuringGetExpiredId = "11111111-2222-4333-8444-555555555552";
    const deletedFirstId = "11111111-2222-4333-8444-555555555553";
    const racedDuringDeleteId = "11111111-2222-4333-8444-555555555554";

    let refs!: CollabAttachmentRefStore;
    let injectOnGet = false;
    let injectOnDelete = false;
    const deletedKeys: string[] = [];

    const blobs: CollabBlobStoragePort = {
      put(key, value) {
        entries.set(key, value);
        return Promise.resolve();
      },
      async get(key) {
        const value = entries.get(key) ?? null;
        if (injectOnGet) {
          injectOnGet = false;
          // Simulate concurrent `BodySettled` re-referencing both attachments while DO yields on R2 get.
          refs.syncEntityAttachmentRefs({
            entityType: "document",
            entityId: "doc-concurrent-get",
            attachmentIds: [racedDuringGetFreshId, racedDuringGetExpiredId],
            now: day37,
          });
        }
        return value;
      },
      async delete(key) {
        deletedKeys.push(key);
        entries.delete(key);
        if (injectOnDelete) {
          injectOnDelete = false;
          // Simulate concurrent `BodySettled` re-referencing the next attachment while DO yields on R2 delete.
          refs.syncEntityAttachmentRefs({
            entityType: "document",
            entityId: "doc-concurrent-delete",
            attachmentIds: [racedDuringDeleteId],
            now: day37,
          });
        }
      },
    };

    try {
      const revisions = new CollabRevisionStore(store, {
        blobStorage: blobs,
        r2ThresholdBytes: 32,
      });
      revisions.ensureMigrated(() => t0);
      refs = new CollabAttachmentRefStore(store, {
        blobStorage: blobs,
        skipMigrations: true,
      });

      // Create an R2-backed revision so `sweepUnreferenced` yields on `await blobStorage.get()`.
      await revisions.recordRevision({
        workspaceId: wsId,
        roomId: "document-body:doc-rev",
        entityType: "document",
        entityId: "doc-rev",
        cause: "edit",
        title: null,
        restoredFromId: null,
        restoredFromCreatedAt: null,
        body: {
          type: "doc",
          content: [
            {
              type: "paragraph",
              attrs: { blockId: "paragraph" },
              content: [{ type: "text", text: "x".repeat(96) }],
            },
          ],
        },
        editorAccountIds: ["u1"],
        now: t0,
      });

      for (const id of [racedDuringGetExpiredId, deletedFirstId, racedDuringDeleteId]) {
        const key = workspaceAttachmentR2Key(wsId, id);
        await blobs.put(key, `bytes:${id}`);
        refs.registerUpload({ attachmentId: id, r2Key: key, uploadedAt: t0 });
      }

      // First sweep on day 7 marks those three unreferenced.
      const markPass = await refs.sweepUnreferenced({ workspaceId: wsId, now: day7 });
      expect(markPass.markedUnreferenced).toBe(3);

      // Register a 4th attachment that is past upload grace by day 37 and not yet marked unreferenced.
      const freshKey = workspaceAttachmentR2Key(wsId, racedDuringGetFreshId);
      await blobs.put(freshKey, `bytes:${racedDuringGetFreshId}`);
      refs.registerUpload({ attachmentId: racedDuringGetFreshId, r2Key: freshKey, uploadedAt: t0 });

      // Now run day 37 sweep with concurrent re-references during BOTH `blobStorage.get()` and `blobStorage.delete()`!
      injectOnGet = true;
      injectOnDelete = true;
      const sweep = await refs.sweepUnreferenced({ workspaceId: wsId, now: day37 });

      // ONLY `deletedFirstId` may be purged; all three concurrently re-referenced attachments MUST survive intact!
      expect(sweep.purgedIds).toEqual([deletedFirstId]);
      expect(deletedKeys).toEqual([workspaceAttachmentR2Key(wsId, deletedFirstId)]);
      expect(entries.has(workspaceAttachmentR2Key(wsId, deletedFirstId))).toBe(false);
      expect(refs.getRef(deletedFirstId)).toBeNull();

      for (const survivorId of [
        racedDuringGetFreshId,
        racedDuringGetExpiredId,
        racedDuringDeleteId,
      ]) {
        expect(entries.has(workspaceAttachmentR2Key(wsId, survivorId))).toBe(true);
        const ref = refs.getRef(survivorId);
        expect(ref).not.toBeNull();
        expect(ref?.unreferencedSince).toBeNull();
      }
    } finally {
      store.close();
    }
  });
});
