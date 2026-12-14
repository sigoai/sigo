import {
  openWorkspaceSyncSession,
  type WorkspaceClientMutateInput,
  type WorkspaceSyncOutboxPort,
  type WorkspaceSyncSession,
} from "@sigo/workspaces/client";
import type { WorkspaceMutateInput, WorkspaceMutateOutput } from "@sigo/workspaces/contract";
import { describe, expect, it } from "vitest";

import {
  DOCUMENT_SYNC_COLLECTIONS,
  documentsCollectionDescriptor,
  moveDocumentOptimistically,
  setDocumentIconOptimistically,
} from "../client.ts";
import {
  DOCUMENTS_COLLECTION,
  MOVE_DOCUMENT_MUTATION,
  SET_DOCUMENT_ICON_MUTATION,
  createDocumentId,
  createWorkspaceDocumentListItem,
} from "../contract.ts";

function createOfflineTestSession(options?: {
  readonly onEnqueue?: (input: WorkspaceClientMutateInput) => Promise<WorkspaceMutateOutput>;
}): {
  readonly session: WorkspaceSyncSession;
  readonly recorded: WorkspaceClientMutateInput[];
  readonly pendingResolvers: Array<{
    resolve: (output: WorkspaceMutateOutput) => void;
    reject: (error: unknown) => void;
  }>;
} {
  const recorded: WorkspaceClientMutateInput[] = [];
  const pendingResolvers: Array<{
    resolve: (output: WorkspaceMutateOutput) => void;
    reject: (error: unknown) => void;
  }> = [];

  const outbox: WorkspaceSyncOutboxPort = {
    enqueue(
      input: WorkspaceClientMutateInput,
      _send: (wire: WorkspaceMutateInput) => Promise<WorkspaceMutateOutput>,
    ): Promise<WorkspaceMutateOutput> {
      recorded.push(input);
      if (options?.onEnqueue) {
        return options.onEnqueue(input);
      }
      return new Promise<WorkspaceMutateOutput>((resolve, reject) => {
        pendingResolvers.push({ resolve, reject });
      });
    },
    pendingCount: () => pendingResolvers.length,
  };

  const session = openWorkspaceSyncSession({
    workspaceId: "ws-doc-client-test",
    serviceOrigin: "https://api.sigo.test",
    getToken: () => "test-token",
    collections: DOCUMENT_SYNC_COLLECTIONS,
    indexedDB: null,
    broadcastChannel: null,
    autoReconnect: false,
    connectWebSocket: () => new Promise(() => {}),
    outbox,
  });

  return { session, recorded, pendingResolvers };
}

describe("document client optimistic mutations", () => {
  it("applies atomic position patch via moveDocumentOptimistically without clobbering concurrent local-title patch", async () => {
    const { session, recorded, pendingResolvers } = createOfflineTestSession();
    try {
      await session.localReady;
      const collection = session.getCollection(documentsCollectionDescriptor);

      const parentId = createDocumentId(1_000);
      const docId = createDocumentId(1_001);
      const projectId = crypto.randomUUID();

      collection.applyOptimisticUpsert(
        "seed-parent",
        createWorkspaceDocumentListItem({ id: parentId, title: "Parent", sortKey: "a1" }, 1_000),
      );
      collection.applyOptimisticUpsert(
        "seed-doc",
        createWorkspaceDocumentListItem(
          { id: docId, title: "Original", sortKey: "a2", projectId },
          1_001,
        ),
      );

      // Local collaborative title edit is active in the collection overlay.
      collection.applyOptimisticPatch(`local-title:${docId}`, docId, {
        title: "Live Edited Title",
      });
      expect(collection.get(docId)?.title).toBe("Live Edited Title");

      // Move the Document under Parent: must patch `{ parentId, sortKey, projectId: null }` atomically
      // while preserving `title: "Live Edited Title"`.
      const movePromise = moveDocumentOptimistically(session, {
        id: docId,
        parentId,
        sortKey: "b4",
      });

      expect(recorded).toHaveLength(1);
      expect(recorded[0]).toMatchObject({
        type: MOVE_DOCUMENT_MUTATION,
        payload: { id: docId, parentId, sortKey: "b4" },
        optimistic: [
          {
            collection: DOCUMENTS_COLLECTION,
            op: "patch",
            id: docId,
            patch: { parentId, sortKey: "b4", projectId: null },
            when: [{ field: "deletedAt", op: "eq", value: null }],
          },
        ],
      });

      // Both overlays compose cleanly.
      expect(collection.get(docId)).toMatchObject({
        id: docId,
        title: "Live Edited Title",
        parentId,
        sortKey: "b4",
        projectId: null,
      });

      // Subsequent title edit also preserves the optimistic position.
      collection.clearOptimistic(`local-title:${docId}`);
      collection.applyOptimisticPatch(`local-title:${docId}`, docId, {
        title: "Live Edited Title v2",
      });
      expect(collection.get(docId)).toMatchObject({
        title: "Live Edited Title v2",
        parentId,
        sortKey: "b4",
      });

      // Server rejects the move (e.g. concurrent cycle) -> position rolls back while local title survives!
      const moveResolver = pendingResolvers[0];
      expect(moveResolver).toBeDefined();
      moveResolver?.reject({
        code: "CONFLICT",
        message: "Cannot move a Document inside itself or one of its nested Documents.",
        data: { reason: "cycle", documentId: docId, parentId },
      });
      await expect(movePromise).rejects.toMatchObject({ code: "CONFLICT" });

      expect(collection.get(docId)).toMatchObject({
        id: docId,
        title: "Live Edited Title v2",
        parentId: null,
        sortKey: "a2",
        projectId,
      });
    } finally {
      session.close();
    }
  });

  it("preserves root projectId when reordering at top level and composes icon patches cleanly", async () => {
    const { session, recorded, pendingResolvers } = createOfflineTestSession();
    try {
      await session.localReady;
      const collection = session.getCollection(documentsCollectionDescriptor);

      const docId = createDocumentId(2_000);
      const projectId = crypto.randomUUID();
      collection.applyOptimisticUpsert(
        "seed-doc",
        createWorkspaceDocumentListItem(
          { id: docId, title: "Runbook", sortKey: "a1", projectId },
          2_000,
        ),
      );

      // Reorder at root level (`parentId: null`) -> patch contains only `{ parentId: null, sortKey }`.
      const movePromise = moveDocumentOptimistically(session, {
        id: docId,
        parentId: null,
        sortKey: "c9",
      });
      expect(recorded[0]?.optimistic).toEqual([
        {
          collection: DOCUMENTS_COLLECTION,
          op: "patch",
          id: docId,
          patch: { parentId: null, sortKey: "c9" },
          when: [{ field: "deletedAt", op: "eq", value: null }],
        },
      ]);
      expect(collection.get(docId)).toMatchObject({
        parentId: null,
        sortKey: "c9",
        projectId,
      });

      // Set icon optimistically alongside pending move.
      const iconPromise = setDocumentIconOptimistically(session, {
        id: docId,
        icon: "book-open",
      });
      expect(recorded[1]).toMatchObject({
        type: SET_DOCUMENT_ICON_MUTATION,
        payload: { id: docId, icon: "book-open" },
        optimistic: [
          {
            collection: DOCUMENTS_COLLECTION,
            op: "patch",
            id: docId,
            patch: { icon: "book-open" },
            when: [{ field: "deletedAt", op: "eq", value: null }],
          },
        ],
      });
      expect(collection.get(docId)).toMatchObject({
        title: "Runbook",
        sortKey: "c9",
        projectId,
        icon: "book-open",
      });

      for (const resolver of pendingResolvers) {
        resolver.resolve({ seq: 1, deduplicated: false, result: {}, changes: [] });
      }
      await Promise.all([movePromise, iconPromise]);
    } finally {
      session.close();
    }
  });
});
