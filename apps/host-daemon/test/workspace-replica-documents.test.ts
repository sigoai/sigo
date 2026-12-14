import {
  CREATE_DOCUMENT_MUTATION,
  DOCUMENTS_COLLECTION,
  createDocumentId,
  createWorkspaceDocumentListItem,
} from "@sigo/documents/contract";
import { openNodeSqliteStore } from "@sigo/sqlite-store";
import type { Workspace } from "@sigo/workspaces/contract";
import { describe, expect, it } from "vitest";

import { readReplicaEntity } from "../src/workspace-replica-entities.ts";
import { openWorkspaceReplicaStore } from "../src/workspace-replica-store.ts";

const WORKSPACE: Workspace = {
  id: "019b0000-0000-7000-8000-000000000001",
  name: "Payments",
  key: "PAY",
  color: "tile-1",
  role: "owner",
  memberCount: 2,
  membersCanInvite: true,
  canInvite: true,
  version: 1,
  createdAt: 100,
  updatedAt: 100,
};

const SCOPE = {
  service: "https://api.example.test",
  accountId: "acct-1",
  receiptId: "rcpt-1",
};

describe("Host daemon Workspace replica Documents (ADR-0069)", () => {
  it("stores metadata-only Document rows without markdown and filters soft-deleted Documents", () => {
    const store = openNodeSqliteStore(":memory:");
    const replica = openWorkspaceReplicaStore("/tmp/unused", () => store);
    try {
      replica.saveCatalog(SCOPE, [WORKSPACE]);
      const docId = createDocumentId(1_765_700_000_000);
      const deletedId = createDocumentId(1_765_700_000_001);
      const activeMeta = createWorkspaceDocumentListItem(
        { id: docId, title: "Checkout runbook" },
        1_000,
        "acct-1",
      );
      const deletedMeta = {
        ...createWorkspaceDocumentListItem(
          { id: deletedId, title: "Old runbook" },
          1_000,
          "acct-1",
        ),
        deletedAt: 2_000,
      };

      const activeEntity = readReplicaEntity(DOCUMENTS_COLLECTION, activeMeta);
      const deletedEntity = readReplicaEntity(DOCUMENTS_COLLECTION, deletedMeta);
      expect(activeEntity).toBeDefined();
      expect(activeEntity?.data).not.toHaveProperty("markdown");

      replica.applySnapshot(SCOPE, WORKSPACE.id, 1, [activeEntity!, deletedEntity!], {
        key: WORKSPACE.key,
        role: WORKSPACE.role,
      });

      const listed = replica.readContent(SCOPE, { action: "document_list", id: WORKSPACE.id });
      expect(listed).toMatchObject({
        type: "document_list",
        documents: [{ id: docId, shortId: activeMeta.shortId, title: "Checkout runbook" }],
      });

      const viewed = replica.readContent(SCOPE, {
        action: "document_view",
        id: WORKSPACE.id,
        documentId: docId,
      });
      expect(viewed).toMatchObject({
        type: "document_view",
        document: { id: docId, title: "Checkout runbook", markdown: "" },
      });

      expect(
        replica.readContent(SCOPE, {
          action: "document_view",
          id: WORKSPACE.id,
          documentId: deletedId,
        }),
      ).toMatchObject({ type: "error", code: "usage" });
    } finally {
      replica.close();
    }
  });

  it("projects queued offline document.create mutations into document_list", () => {
    const store = openNodeSqliteStore(":memory:");
    const replica = openWorkspaceReplicaStore("/tmp/unused", () => store);
    try {
      replica.saveCatalog(SCOPE, [WORKSPACE]);
      replica.applySnapshot(SCOPE, WORKSPACE.id, 1, [], {
        key: WORKSPACE.key,
        role: WORKSPACE.role,
      });
      const offlineId = createDocumentId(1_765_700_000_050);
      expect(
        replica.enqueue(SCOPE, WORKSPACE.id, {
          mutationId: crypto.randomUUID(),
          type: CREATE_DOCUMENT_MUTATION,
          payload: { id: offlineId, title: "Offline draft" },
        }),
      ).toBe("ok");

      const reply = replica.readContent(SCOPE, { action: "document_list", id: WORKSPACE.id });
      expect(reply).toMatchObject({
        type: "document_list",
        documents: [expect.objectContaining({ id: offlineId, title: "Offline draft" })],
      });
    } finally {
      replica.close();
    }
  });
});
