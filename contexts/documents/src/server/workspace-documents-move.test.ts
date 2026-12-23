import { openNodeSqliteStore } from "@sigo/sqlite-store";
import { CREATE_PROJECT_MUTATION } from "@sigo/workspaces/contract";
import { createProjectsWorkspaceModule, WorkspaceStoreKernel } from "@sigo/workspaces/server";
import { expect, it } from "vitest";

import {
  CREATE_DOCUMENT_MUTATION,
  DOCUMENT_TREE_CHECKSUM_QUERY,
  LIST_DOCUMENTS_QUERY,
  MOVE_DOCUMENT_MUTATION,
  SET_DOCUMENT_ICON_MUTATION,
  SET_DOCUMENT_PROJECT_MUTATION,
  computeDocumentTreeChecksum,
  createDocumentId,
  generateSortKeyBetween,
  resolveDocumentProjectId,
  workspaceDocumentListItemSchema,
  type WorkspaceDocumentListItem,
} from "../contract.ts";
import { createWorkspaceDocumentsModule } from "./workspace-documents.ts";

function createTestKernel(initialNow = 1_000) {
  const store = openNodeSqliteStore(":memory:");
  let now = initialNow;
  const kernel = new WorkspaceStoreKernel({
    verifyOutgoing: true,
    store,
    now: () => now,
    modules: [createProjectsWorkspaceModule(), createWorkspaceDocumentsModule()],
  });
  const mutate = (
    type: string,
    payload: unknown,
    accountId = "owner",
    mutationId = crypto.randomUUID(),
  ) => kernel.executeMutation({ accountId, type, payload, mutationId });
  const listDocuments = async (accountId = "owner"): Promise<WorkspaceDocumentListItem[]> => {
    const raw = await kernel.query({ accountId, type: LIST_DOCUMENTS_QUERY, payload: null });
    return workspaceDocumentListItemSchema.array().parse(raw);
  };
  return {
    store,
    kernel,
    mutate,
    listDocuments,
    advanceNow: (next: number) => {
      now = next;
    },
    getNow: () => now,
  };
}

async function seedRoster(kernel: WorkspaceStoreKernel) {
  await kernel.applyRosterSnapshot({
    workspaceId: "ws-docs",
    workspaceKey: "PAY",
    rosterVersion: 1,
    deletedAt: null,
    members: [
      { accountId: "owner", role: "owner", name: "Leen" },
      { accountId: "member", role: "member", name: "Mei" },
      { accountId: "guest", role: "guest", name: "Visitor" },
    ],
  });
}

it("reorders siblings via fractional index, moves subtrees across levels, records moved events, and maintains tree checksum", async () => {
  const { store, kernel, mutate, listDocuments, advanceNow } = createTestKernel(1_000);
  try {
    await seedRoster(kernel);
    const aId = createDocumentId(1_000);
    const bId = createDocumentId(1_001);
    const cId = createDocumentId(1_002);
    const bChildId = createDocumentId(1_003);

    await mutate(CREATE_DOCUMENT_MUTATION, { id: aId, title: "Alpha" });
    await mutate(CREATE_DOCUMENT_MUTATION, { id: bId, title: "Beta" });
    await mutate(CREATE_DOCUMENT_MUTATION, { id: cId, title: "Gamma" });
    await mutate(CREATE_DOCUMENT_MUTATION, { id: bChildId, title: "Beta child", parentId: bId });

    const before = await listDocuments();
    const rootsBefore = before.filter((doc) => doc.parentId === null);
    expect(rootsBefore.map((doc) => doc.id)).toEqual([aId, bId, cId]);
    const checksumBefore = await kernel.query({
      accountId: "owner",
      type: DOCUMENT_TREE_CHECKSUM_QUERY,
      payload: null,
    });
    expect(checksumBefore).toBe(computeDocumentTreeChecksum(before));

    // Reorder Gamma between Alpha and Beta using jittered fractional index.
    const betweenAB = generateSortKeyBetween(rootsBefore[0]?.sortKey, rootsBefore[1]?.sortKey);
    advanceNow(2_000);
    const reorder = await mutate(MOVE_DOCUMENT_MUTATION, {
      id: cId,
      parentId: null,
      sortKey: betweenAB,
    });
    expect(reorder.result).toMatchObject({
      document: { id: cId, parentId: null, sortKey: betweenAB, updatedAt: 2_000 },
    });

    const afterReorder = await listDocuments();
    expect(afterReorder.filter((doc) => doc.parentId === null).map((doc) => doc.id)).toEqual([
      aId,
      cId,
      bId,
    ]);

    const checksumAfterReorder = await kernel.query({
      accountId: "owner",
      type: DOCUMENT_TREE_CHECKSUM_QUERY,
      payload: null,
    });
    expect(checksumAfterReorder).toBe(computeDocumentTreeChecksum(afterReorder));
    expect(checksumAfterReorder).not.toBe(checksumBefore);

    // Move Beta (carrying Beta child) inside Alpha.
    advanceNow(3_000);
    const nestKey = generateSortKeyBetween(null, null);
    await mutate(MOVE_DOCUMENT_MUTATION, { id: bId, parentId: aId, sortKey: nestKey }, "member");
    const afterNest = await listDocuments();
    const betaAfter = afterNest.find((doc) => doc.id === bId);
    const betaChildAfter = afterNest.find((doc) => doc.id === bChildId);
    expect(betaAfter).toMatchObject({ parentId: aId, sortKey: nestKey });
    expect(betaChildAfter).toMatchObject({ parentId: bId });

    const movedEvents = store.all(
      "SELECT document_id AS documentId, kind, actor_id AS actorId FROM document_events WHERE kind = 'moved' ORDER BY created_at",
    );
    expect(movedEvents).toEqual([
      { documentId: cId, kind: "moved", actorId: "owner" },
      { documentId: bId, kind: "moved", actorId: "member" },
    ]);

    // Guest cannot move Documents.
    await expect(
      mutate(MOVE_DOCUMENT_MUTATION, { id: bId, parentId: null, sortKey: "z" }, "guest"),
    ).rejects.toMatchObject({ code: "GUEST_READ_ONLY" });
  } finally {
    store.close();
  }
});

it("refuses self, direct-child, deep-descendant, and concurrent cycle moves in one transaction", async () => {
  const { store, kernel, mutate, listDocuments } = createTestKernel(1_000);
  try {
    await seedRoster(kernel);
    const rootId = createDocumentId(1_000);
    const childId = createDocumentId(1_001);
    const grandchildId = createDocumentId(1_002);
    const peerId = createDocumentId(1_003);

    await mutate(CREATE_DOCUMENT_MUTATION, { id: rootId, title: "Root" });
    await mutate(CREATE_DOCUMENT_MUTATION, { id: childId, title: "Child", parentId: rootId });
    await mutate(CREATE_DOCUMENT_MUTATION, {
      id: grandchildId,
      title: "Grandchild",
      parentId: childId,
    });
    await mutate(CREATE_DOCUMENT_MUTATION, { id: peerId, title: "Peer" });

    // Self-move.
    await expect(
      mutate(MOVE_DOCUMENT_MUTATION, { id: rootId, parentId: rootId, sortKey: "aV" }),
    ).rejects.toMatchObject({
      code: "CONFLICT",
      data: { reason: "cycle", documentId: rootId, parentId: rootId },
    });

    // Direct child move.
    await expect(
      mutate(MOVE_DOCUMENT_MUTATION, { id: rootId, parentId: childId, sortKey: "aV" }),
    ).rejects.toMatchObject({
      code: "CONFLICT",
      data: { reason: "cycle", documentId: rootId, parentId: childId },
    });

    // Deep descendant move.
    await expect(
      mutate(MOVE_DOCUMENT_MUTATION, { id: rootId, parentId: grandchildId, sortKey: "aV" }),
    ).rejects.toMatchObject({
      code: "CONFLICT",
      data: { reason: "cycle", documentId: rootId, parentId: grandchildId },
    });

    // Concurrent cycle: client A moves Peer under Root (succeeds), client B moves Root under Peer (refused).
    await mutate(MOVE_DOCUMENT_MUTATION, { id: peerId, parentId: rootId, sortKey: "bV" }, "owner");
    await expect(
      mutate(MOVE_DOCUMENT_MUTATION, { id: rootId, parentId: peerId, sortKey: "bV" }, "member"),
    ).rejects.toMatchObject({
      code: "CONFLICT",
      data: { reason: "cycle", documentId: rootId, parentId: peerId },
    });

    // Tree remains intact and acyclic.
    const docs = await listDocuments();
    expect(docs.find((d) => d.id === rootId)?.parentId).toBeNull();
    expect(docs.find((d) => d.id === peerId)?.parentId).toBe(rootId);

    // Soft-deleted document or soft-deleted parent cannot be moved.
    store.run("UPDATE documents SET deleted_at = 5000 WHERE id = ?", grandchildId);
    await expect(
      mutate(MOVE_DOCUMENT_MUTATION, { id: grandchildId, parentId: null, sortKey: "zV" }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(
      mutate(MOVE_DOCUMENT_MUTATION, { id: peerId, parentId: grandchildId, sortKey: "zV" }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  } finally {
    store.close();
  }
});

it("inherits root Project across moves, clears project_id when nesting a root, and restricts set_project to roots", async () => {
  const { store, kernel, mutate, listDocuments } = createTestKernel(1_000);
  try {
    await seedRoster(kernel);
    const projectA = crypto.randomUUID();
    const projectB = crypto.randomUUID();
    await mutate(CREATE_PROJECT_MUTATION, { id: projectA, name: "Project A" });
    await mutate(CREATE_PROJECT_MUTATION, { id: projectB, name: "Project B" });

    const rootA = createDocumentId(1_000);
    const childA = createDocumentId(1_001);
    const grandA = createDocumentId(1_002);
    const rootB = createDocumentId(1_003);

    await mutate(CREATE_DOCUMENT_MUTATION, { id: rootA, title: "Root A", projectId: projectA });
    await mutate(CREATE_DOCUMENT_MUTATION, { id: childA, title: "Child A", parentId: rootA });
    await mutate(CREATE_DOCUMENT_MUTATION, { id: grandA, title: "Grand A", parentId: childA });
    await mutate(CREATE_DOCUMENT_MUTATION, { id: rootB, title: "Root B", projectId: projectB });

    // Reordering Root A at top level preserves Project A.
    await mutate(MOVE_DOCUMENT_MUTATION, { id: rootA, parentId: null, sortKey: "z1" });
    let docs = await listDocuments();
    expect(docs.find((d) => d.id === rootA)?.projectId).toBe(projectA);
    expect(resolveDocumentProjectId(docs, grandA)).toBe(projectA);

    // Moving Child A (with Grand A) under Root B makes the subtree follow Project B.
    await mutate(MOVE_DOCUMENT_MUTATION, { id: childA, parentId: rootB, sortKey: "aV" });
    docs = await listDocuments();
    expect(docs.find((d) => d.id === childA)?.projectId).toBeNull();
    expect(resolveDocumentProjectId(docs, childA)).toBe(projectB);
    expect(resolveDocumentProjectId(docs, grandA)).toBe(projectB);
    await expect(
      mutate(SET_DOCUMENT_PROJECT_MUTATION, { id: childA, projectId: projectA }),
    ).rejects.toMatchObject({ code: "INVALID_MUTATION" });

    // Moving Root A (previously assigned to Project A) under Root B clears stored project_id
    // (satisfying CHECK constraint) and inherits Project B.
    await mutate(MOVE_DOCUMENT_MUTATION, { id: rootA, parentId: rootB, sortKey: "bV" });
    docs = await listDocuments();
    expect(docs.find((d) => d.id === rootA)).toMatchObject({ parentId: rootB, projectId: null });
    expect(resolveDocumentProjectId(docs, rootA)).toBe(projectB);
    await expect(
      mutate(SET_DOCUMENT_PROJECT_MUTATION, { id: rootA, projectId: projectA }),
    ).rejects.toMatchObject({ code: "INVALID_MUTATION" });

    // Promoting Child A to top level makes it an unattached root that can be assigned a Project.
    await mutate(MOVE_DOCUMENT_MUTATION, { id: childA, parentId: null, sortKey: "z2" });
    docs = await listDocuments();
    expect(docs.find((d) => d.id === childA)).toMatchObject({ parentId: null, projectId: null });
    expect(resolveDocumentProjectId(docs, grandA)).toBeNull();

    await mutate(SET_DOCUMENT_PROJECT_MUTATION, { id: childA, projectId: projectA });
    docs = await listDocuments();
    expect(resolveDocumentProjectId(docs, childA)).toBe(projectA);
    expect(resolveDocumentProjectId(docs, grandA)).toBe(projectA);
  } finally {
    store.close();
  }
});

it("sets and clears Document icons for Owner/Member, records events, and rejects Guests", async () => {
  const { store, kernel, mutate, listDocuments, advanceNow } = createTestKernel(1_000);
  try {
    await seedRoster(kernel);
    const docId = createDocumentId(1_000);
    await mutate(CREATE_DOCUMENT_MUTATION, { id: docId, title: "Runbook" });

    // Guest is rejected.
    await expect(
      mutate(SET_DOCUMENT_ICON_MUTATION, { id: docId, icon: "book-open" }, "guest"),
    ).rejects.toMatchObject({ code: "GUEST_READ_ONLY" });

    // Member sets icon.
    advanceNow(2_000);
    await expect(
      mutate(SET_DOCUMENT_ICON_MUTATION, { id: docId, icon: "book-open" }, "member"),
    ).resolves.toMatchObject({
      result: { document: { id: docId, icon: "book-open", updatedAt: 2_000 } },
    });

    // Owner clears icon.
    advanceNow(3_000);
    await expect(
      mutate(SET_DOCUMENT_ICON_MUTATION, { id: docId, icon: null }, "owner"),
    ).resolves.toMatchObject({
      result: { document: { id: docId, icon: null, updatedAt: 3_000 } },
    });

    const docs = await listDocuments();
    expect(docs.find((d) => d.id === docId)?.icon).toBeNull();

    const iconEvents = store.all(
      "SELECT kind, actor_id AS actorId, payload_json AS payloadJson FROM document_events WHERE kind = 'icon_changed' ORDER BY created_at",
    );
    expect(iconEvents).toHaveLength(2);

    // Deleted document is rejected.
    store.run("UPDATE documents SET deleted_at = 4000 WHERE id = ?", docId);
    await expect(
      mutate(SET_DOCUMENT_ICON_MUTATION, { id: docId, icon: "shield" }, "owner"),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  } finally {
    store.close();
  }
});
