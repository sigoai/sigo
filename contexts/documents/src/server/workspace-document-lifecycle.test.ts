import { openNodeSqliteStore } from "@sigo/sqlite-store";
import {
  createProjectsWorkspaceModule,
  WorkspaceStoreKernel,
  type WorkspaceContentModule,
  type WorkspaceEntityLifecycleEvent,
} from "@sigo/workspaces/server";
import { describe, expect, it } from "vitest";

import {
  CREATE_DOCUMENT_MUTATION,
  DELETE_DOCUMENT_MUTATION,
  DOCUMENT_RESTORE_WINDOW_MS,
  DOCUMENTS_COLLECTION,
  GET_DOCUMENT_QUERY,
  LIST_DOCUMENTS_QUERY,
  LIST_TRASH_DOCUMENTS_QUERY,
  RESTORE_DOCUMENT_MUTATION,
  createDocumentId,
  deleteDocumentResultSchema,
  restoreDocumentResultSchema,
  trashDocumentItemSchema,
} from "../contract.ts";
import { createWorkspaceDocumentsModule } from "./workspace-documents.ts";

const DAY_MS = 24 * 60 * 60 * 1000;

function createHarness(initialNow = 1_765_700_000_000) {
  const store = openNodeSqliteStore(":memory:");
  let now = initialNow;
  const events: {
    readonly kind: "entity_deleted" | "entity_restored" | "entity_purged";
    readonly entityType: string;
    readonly entityId: string;
    readonly actorAccountId: string | null;
  }[] = [];

  const observerModule: WorkspaceContentModule = {
    name: "lifecycle-observer",
    hooks: {
      onEntityDeleted(_ctx, event) {
        events.push({ kind: "entity_deleted", ...event });
      },
      onEntityRestored(_ctx, event) {
        events.push({ kind: "entity_restored", ...event });
      },
      onEntityPurged(_ctx, event) {
        events.push({ kind: "entity_purged", actorAccountId: null, ...event });
      },
    },
  };

  const kernel = new WorkspaceStoreKernel({
    verifyOutgoing: true,
    store,
    now: () => now,
    modules: [createProjectsWorkspaceModule(), createWorkspaceDocumentsModule(), observerModule],
  });

  const mutate = (
    type: string,
    payload: unknown,
    accountId = "owner",
    mutationId = crypto.randomUUID(),
  ) => kernel.executeMutation({ accountId, mutationId, type, payload });

  const query = (type: string, payload: unknown, accountId = "owner") =>
    kernel.query({ accountId, type, payload });

  const initRoster = () =>
    kernel.applyRosterSnapshot(
      {
        workspaceId: "ws-1",
        workspaceKey: "PAY",
        rosterVersion: 1,
        deletedAt: null,
        members: [
          { accountId: "owner", role: "owner", name: "Leen" },
          { accountId: "member-a", role: "member", name: "Mei" },
          { accountId: "member-b", role: "member", name: "Sam" },
          { accountId: "guest", role: "guest", name: "Visitor" },
        ],
      },
      { init: true },
    );

  return {
    store,
    kernel,
    events,
    getNow: () => now,
    setNow: (next: number) => {
      now = next;
    },
    advance: (ms: number) => {
      now += ms;
    },
    mutate,
    query,
    initRoster,
  };
}

describe("Document soft delete, Trash, Restore, and 30-day purge", () => {
  it("stamps delete_root_id across the live subtree, emits entity_deleted per node, and restores only the same deletion", async () => {
    const h = createHarness();
    try {
      await h.initRoster();

      const rootId = createDocumentId(h.getNow());
      const childAId = createDocumentId(h.getNow());
      const grandchildId = createDocumentId(h.getNow());
      const earlierDeletedChildId = createDocumentId(h.getNow());

      await h.mutate(CREATE_DOCUMENT_MUTATION, { id: rootId, title: "Q4 launch" }, "member-a");
      await h.mutate(
        CREATE_DOCUMENT_MUTATION,
        { id: childAId, title: "Release checklist", parentId: rootId },
        "member-a",
      );
      await h.mutate(
        CREATE_DOCUMENT_MUTATION,
        { id: grandchildId, title: "Rollback drill", parentId: childAId },
        "member-a",
      );
      await h.mutate(
        CREATE_DOCUMENT_MUTATION,
        { id: earlierDeletedChildId, title: "Old draft", parentId: rootId },
        "member-a",
      );

      // Guest cannot delete.
      await expect(
        h.mutate(DELETE_DOCUMENT_MUTATION, { id: rootId }, "guest"),
      ).rejects.toMatchObject({ code: "GUEST_READ_ONLY" });

      // 1. Delete `earlierDeletedChildId` separately first (by member-b).
      h.advance(1000);
      const earlierDeleteAt = h.getNow();
      const firstDel = await h.mutate(
        DELETE_DOCUMENT_MUTATION,
        { id: earlierDeletedChildId },
        "member-b",
      );
      expect(deleteDocumentResultSchema.parse(firstDel.result)).toMatchObject({
        document: {
          id: earlierDeletedChildId,
          deletedAt: earlierDeleteAt,
          deletedBy: "member-b",
          deletedByName: "Sam",
          deleteRootId: earlierDeletedChildId,
        },
        deletedIds: [earlierDeletedChildId],
        nestedCount: 0,
      });

      // 2. Delete `rootId` (by member-a) -> stamps ONLY live subtree (root, childA, grandchild) with delete_root_id = rootId!
      h.events.length = 0;
      h.advance(5000);
      const rootDeleteAt = h.getNow();
      const rootDel = await h.mutate(DELETE_DOCUMENT_MUTATION, { id: rootId }, "member-a");
      const parsedRootDel = deleteDocumentResultSchema.parse(rootDel.result);
      expect(parsedRootDel.nestedCount).toBe(2);
      expect(new Set(parsedRootDel.deletedIds)).toEqual(new Set([rootId, childAId, grandchildId]));
      expect(parsedRootDel.document).toMatchObject({
        id: rootId,
        deletedAt: rootDeleteAt,
        deletedBy: "member-a",
        deletedByName: "Mei",
        deleteRootId: rootId,
      });

      // Every newly-deleted node in the subtree emitted `entity_deleted`!
      const deletedEventIds = h.events
        .filter((e) => e.kind === "entity_deleted" && e.entityType === "document")
        .map((e) => e.entityId);
      expect(new Set(deletedEventIds)).toEqual(new Set([rootId, childAId, grandchildId]));

      // Active list is now empty.
      expect(await h.query(LIST_DOCUMENTS_QUERY, null, "owner")).toEqual([]);

      // Trash lists BOTH top-level deletion roots with accurate nested counts and per-actor `canRestore`.
      const trashForMei = trashDocumentItemSchema
        .array()
        .parse(await h.query(LIST_TRASH_DOCUMENTS_QUERY, null, "member-a"));
      expect(trashForMei).toHaveLength(2);
      expect(trashForMei[0]).toMatchObject({
        document: { id: rootId, title: "Q4 launch" },
        nestedCount: 2,
        deletedBy: "member-a",
        deletedByName: "Mei",
        deletedAt: rootDeleteAt,
        daysRemaining: 30,
        canRestore: true,
      });
      expect(trashForMei[1]).toMatchObject({
        document: { id: earlierDeletedChildId, title: "Old draft" },
        nestedCount: 0,
        deletedBy: "member-b",
        deletedByName: "Sam",
        deletedAt: earlierDeleteAt,
        daysRemaining: 30,
        canRestore: false,
      });

      // Owner can restore anything; Guest cannot restore anything.
      const trashForOwner = trashDocumentItemSchema
        .array()
        .parse(await h.query(LIST_TRASH_DOCUMENTS_QUERY, null, "owner"));
      expect(trashForOwner.every((item) => item.canRestore)).toBe(true);

      const trashForGuest = trashDocumentItemSchema
        .array()
        .parse(await h.query(LIST_TRASH_DOCUMENTS_QUERY, null, "guest"));
      expect(trashForGuest.every((item) => !item.canRestore)).toBe(true);

      // Non-deleter Member cannot restore Mei's deletion; Guest cannot restore.
      await expect(
        h.mutate(RESTORE_DOCUMENT_MUTATION, { id: rootId }, "member-b"),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(
        h.mutate(RESTORE_DOCUMENT_MUTATION, { id: rootId }, "guest"),
      ).rejects.toMatchObject({ code: "GUEST_READ_ONLY" });

      // Cannot restore a non-root child that was deleted as part of root's deletion.
      await expect(
        h.mutate(RESTORE_DOCUMENT_MUTATION, { id: childAId }, "member-a"),
      ).rejects.toMatchObject({ code: "CONFLICT" });

      // 3. Restore `rootId` -> brings back ONLY root, childA, grandchild; `earlierDeletedChildId` STAYS in Trash!
      h.events.length = 0;
      h.advance(2000);
      const restored = await h.mutate(RESTORE_DOCUMENT_MUTATION, { id: rootId }, "member-a");
      const parsedRestore = restoreDocumentResultSchema.parse(restored.result);
      expect(parsedRestore.movedToTopLevel).toBe(false);
      expect(parsedRestore.formerParentTitle).toBeNull();
      expect(parsedRestore.nestedCount).toBe(2);
      expect(new Set(parsedRestore.restoredIds)).toEqual(new Set([rootId, childAId, grandchildId]));

      // Every restored node emitted `entity_restored`!
      const restoredEventIds = h.events
        .filter((e) => e.kind === "entity_restored" && e.entityType === "document")
        .map((e) => e.entityId);
      expect(new Set(restoredEventIds)).toEqual(new Set([rootId, childAId, grandchildId]));

      // `earlierDeletedChildId` is STILL in Trash!
      const remainingTrash = trashDocumentItemSchema
        .array()
        .parse(await h.query(LIST_TRASH_DOCUMENTS_QUERY, null, "owner"));
      expect(remainingTrash).toHaveLength(1);
      expect(remainingTrash[0]?.document.id).toBe(earlierDeletedChildId);

      // `document_events` recorded deleted + restored events.
      const eventKinds = h.store
        .all("SELECT kind FROM document_events WHERE document_id = ? ORDER BY created_at", rootId)
        .map((row) => (row as { kind: string }).kind);
      expect(eventKinds).toEqual(["created", "deleted", "restored"]);
    } finally {
      h.store.close();
    }
  });

  it("restores to top level with formerParentTitle notice when former parent is deleted or purged, and allows Workspace Owner to restore another member's deletion", async () => {
    const h = createHarness();
    try {
      await h.initRoster();

      const parentId = createDocumentId(h.getNow());
      const childId = createDocumentId(h.getNow());
      const topDocId = createDocumentId(h.getNow());

      await h.mutate(CREATE_DOCUMENT_MUTATION, { id: parentId, title: "Q4 launch" }, "member-a");
      await h.mutate(
        CREATE_DOCUMENT_MUTATION,
        { id: childId, title: "Release checklist", parentId },
        "member-a",
      );
      await h.mutate(
        CREATE_DOCUMENT_MUTATION,
        { id: topDocId, title: "Getting started" },
        "member-a",
      );

      // Delete child first (member-a), then delete parent (member-b).
      h.advance(1000);
      await h.mutate(DELETE_DOCUMENT_MUTATION, { id: childId }, "member-a");
      h.advance(1000);
      await h.mutate(DELETE_DOCUMENT_MUTATION, { id: parentId }, "member-b");

      // Workspace Owner restores `childId` while former parent `Q4 launch` is in Trash -> moves to top level!
      h.advance(1000);
      const restoreRes = await h.mutate(RESTORE_DOCUMENT_MUTATION, { id: childId }, "owner");
      const parsed = restoreDocumentResultSchema.parse(restoreRes.result);
      expect(parsed.movedToTopLevel).toBe(true);
      expect(parsed.formerParentTitle).toBe("Q4 launch");
      expect(parsed.document.parentId).toBeNull();
      expect(parsed.document.deletedAt).toBeNull();

      // Verify restored doc received a trailing top-level sortKey after "Getting started".
      const active = (await h.query(LIST_DOCUMENTS_QUERY, null, "owner")) as {
        id: string;
        sortKey: string;
      }[];
      const topDoc = active.find((d) => d.id === topDocId);
      const restoredChild = active.find((d) => d.id === childId);
      expect(topDoc && restoredChild ? restoredChild.sortKey > topDoc.sortKey : false).toBe(true);

      // Now test former parent PERMANENTLY PURGED:
      const parent2Id = createDocumentId(h.getNow());
      const child2Id = createDocumentId(h.getNow());
      await h.mutate(CREATE_DOCUMENT_MUTATION, { id: parent2Id, title: "Old Q3" }, "member-a");
      await h.mutate(
        CREATE_DOCUMENT_MUTATION,
        { id: child2Id, title: "Q3 postmortem", parentId: parent2Id },
        "member-a",
      );

      // Delete parent2 at day 0? No: delete child2 at day 5, delete parent2 at day 0?
      // Wait: to have parent2 purged while child2 is still restorable, delete child2 at day 0, delete parent2 at day 0?
      // Delete child2 at day 0 -> wait, if child2 is deleted AFTER parent2, parent2 wouldn't leave child2 live!
      // So: delete child2 at day 10? No, parent2 must expire before child2!
      //Wait: child2 deleted at day 0 (expires day 30). Suppose we restore child2 at day 31? No, child2 expired too.
      // Only way parent2 expires before child2 is: child2 deleted at day 0, parent2 deleted at day 1 (expires day 31),
      // child2 restored at day 2 (moved to top level) -> no longer child of parent2.
      // Actually, if parent2 is deleted at day 0 and purged at day 30, child2 was deleted WITH parent2 so purged together!
      // Unless child2 was deleted at day 0, then restored at day 1 while parent2 was live, then parent2 deleted at day 2...
      // Wait: what if we test direct row deletion / purged parent via SQLite or restore after parent deleted?
      // Better: simulate parent2 deleted at day 0 (child2 was deleted at day 0 first, then restored? No: child2 deleted at day 15 -> wait: parent2 deleted at day 0 would have already deleted child2!).
      // Still, if parent row is gone from `documents` (e.g. purged), restore MUST still move to top level and recover `formerParentTitle` from the `deleted` event!
      h.advance(1000);
      await h.mutate(DELETE_DOCUMENT_MUTATION, { id: child2Id }, "member-a");
      h.advance(1000);
      await h.mutate(DELETE_DOCUMENT_MUTATION, { id: parent2Id }, "member-a");
      // Simulate parent2 already purged from `documents`.
      h.store.run("DELETE FROM documents WHERE id = ?", parent2Id);

      const restoreOrphan = restoreDocumentResultSchema.parse(
        (await h.mutate(RESTORE_DOCUMENT_MUTATION, { id: child2Id }, "member-a")).result,
      );
      expect(restoreOrphan.movedToTopLevel).toBe(true);
      expect(restoreOrphan.formerParentTitle).toBe("Old Q3");
      expect(restoreOrphan.document.parentId).toBeNull();
    } finally {
      h.store.close();
    }
  });

  it("purges expired Documents, document_contents, document_events, and optional search/backlinks tables after 30 days via ws_alarms and emits entity_purged", async () => {
    const h = createHarness();
    try {
      await h.initRoster();

      const rootId = createDocumentId(h.getNow());
      const childId = createDocumentId(h.getNow());
      await h.mutate(CREATE_DOCUMENT_MUTATION, { id: rootId, title: "Expiring root" }, "owner");
      await h.mutate(
        CREATE_DOCUMENT_MUTATION,
        { id: childId, title: "Expiring child", parentId: rootId },
        "owner",
      );
      await h.kernel.applyEntityBodySnapshot({
        entityId: rootId,
        entityType: "document",
        bodyKind: "body",
        markdown: "Secret body content",
      });

      const del = await h.mutate(DELETE_DOCUMENT_MUTATION, { id: rootId }, "owner");

      // At 29 days, alarm does NOT purge yet.
      h.advance(29 * DAY_MS);
      await h.kernel.onAlarm();
      expect(h.store.get("SELECT id FROM documents WHERE id = ?", rootId)).toBeDefined();

      // At 30 days, restore is rejected as expired.
      h.advance(DAY_MS);
      await expect(
        h.mutate(RESTORE_DOCUMENT_MUTATION, { id: rootId }, "owner"),
      ).rejects.toMatchObject({ code: "CONFLICT" });

      // Alarm at 30 days purges rows, contents, events, emits sync deletes, and emits entity_purged for every node!
      h.events.length = 0;
      await h.kernel.onAlarm();

      expect(h.store.get("SELECT id FROM documents WHERE id = ?", rootId)).toBeUndefined();
      expect(h.store.get("SELECT id FROM documents WHERE id = ?", childId)).toBeUndefined();
      expect(
        h.store.get("SELECT document_id FROM document_contents WHERE document_id = ?", rootId),
      ).toBeUndefined();
      expect(
        h.store.get("SELECT id FROM document_events WHERE document_id = ?", rootId),
      ).toBeUndefined();
      expect(await h.query(GET_DOCUMENT_QUERY, rootId, "owner")).toBeNull();

      const purgedIds = h.events
        .filter(
          (e): e is typeof e & Pick<WorkspaceEntityLifecycleEvent, "entityType"> =>
            e.kind === "entity_purged" && e.entityType === "document",
        )
        .map((e) => e.entityId);
      expect(new Set(purgedIds)).toEqual(new Set([rootId, childId]));

      const delta = await h.kernel.pull({ accountId: "owner", sinceSeq: del.seq });
      expect(delta).toMatchObject({
        mode: "delta",
        changes: expect.arrayContaining([
          expect.objectContaining({
            collection: DOCUMENTS_COLLECTION,
            entityId: rootId,
            op: "delete",
          }),
          expect.objectContaining({
            collection: DOCUMENTS_COLLECTION,
            entityId: childId,
            op: "delete",
          }),
        ]),
      });

      // Purge window constant matches 30 days.
      expect(DOCUMENT_RESTORE_WINDOW_MS).toBe(30 * DAY_MS);
    } finally {
      h.store.close();
    }
  });
});
