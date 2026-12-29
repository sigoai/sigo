import {
  listSchemaObjects,
  openNodeSqliteStore,
  runNamespaceMigrations,
  type NamespaceMigrationSet,
} from "@sigo/sqlite-store";
import {
  CREATE_PROJECT_MUTATION,
  DELETE_PROJECT_MUTATION,
  PROJECTS_COLLECTION,
  RESTORE_PROJECT_MUTATION,
} from "@sigo/workspaces/contract";
import { createProjectsWorkspaceModule, WorkspaceStoreKernel } from "@sigo/workspaces/server";
import { expect, it } from "vitest";

import {
  CREATE_DOCUMENT_MUTATION,
  DOCUMENTS_COLLECTION,
  GET_DOCUMENT_QUERY,
  LIST_DOCUMENTS_QUERY,
  createDocumentId,
  documentShortIdFromId,
} from "../contract.ts";
import { createWorkspaceDocumentsModule } from "./workspace-documents.ts";

it("moves a Document tree by mutating only its root, syncs metadata only, and writes derived content via BodySettled", async () => {
  const store = openNodeSqliteStore(":memory:");
  let now = 100;
  const kernel = new WorkspaceStoreKernel({
    verifyOutgoing: true,
    store,
    now: () => now,
    modules: [createProjectsWorkspaceModule(), createWorkspaceDocumentsModule()],
  });
  const projectId = crypto.randomUUID();
  const nextProjectId = crypto.randomUUID();
  const rootId = createDocumentId(now);
  const childId = createDocumentId(now);
  const grandchildId = createDocumentId(now);

  const mutate = (
    type: string,
    payload: unknown,
    mutationId = crypto.randomUUID(),
    accountId = "owner",
  ) => kernel.executeMutation({ accountId, type, payload, mutationId });

  try {
    await kernel.applyRosterSnapshot({
      workspaceId: "workspace",
      workspaceKey: "DOC",
      rosterVersion: 1,
      deletedAt: null,
      members: [
        { accountId: "owner", role: "owner", name: "Leen" },
        { accountId: "guest", role: "guest", name: "Visitor" },
      ],
    });
    await mutate("projects.create", { id: projectId, name: "One" });
    await mutate("projects.create", { id: nextProjectId, name: "Two" });

    // Guests cannot create Documents.
    await expect(
      mutate(
        "documents.create",
        { id: createDocumentId(now), title: "Blocked" },
        undefined,
        "guest",
      ),
    ).rejects.toMatchObject({ code: "GUEST_READ_ONLY" });

    await expect(
      mutate("documents.create", { id: rootId, title: "Root", projectId }),
    ).resolves.toMatchObject({
      result: {
        document: {
          id: rootId,
          shortId: documentShortIdFromId(rootId),
          projectId,
          createdBy: "owner",
          lastEditedBy: "owner",
        },
      },
    });
    await mutate("documents.create", { id: childId, title: "Child", parentId: rootId });
    await mutate("documents.create", {
      id: grandchildId,
      title: "Grandchild",
      parentId: childId,
    });
    await expect(
      mutate("documents.create", {
        id: createDocumentId(now),
        title: "Invalid child",
        parentId: childId,
        projectId,
      }),
    ).rejects.toMatchObject({ code: "INVALID_MUTATION" });
    await expect(
      mutate("documents.set_project", { id: grandchildId, projectId: null }),
    ).rejects.toMatchObject({ code: "INVALID_MUTATION" });
    await expect(
      mutate("documents.set_project", { id: rootId, projectId: crypto.randomUUID() }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });

    // Body state exposes `seedTitle` for first room load.
    expect(kernel.getEntityBodyState("document", rootId, "body")).toEqual({
      exists: true,
      deleted: false,
      seedMarkdown: null,
      seedTitle: "Root",
    });

    now = 200;
    const mutationId = crypto.randomUUID();
    const move = await mutate(
      "documents.set_project",
      { id: rootId, projectId: nextProjectId },
      mutationId,
    );
    expect(move.changes).toEqual([
      expect.objectContaining({
        collection: "documents",
        entityId: rootId,
        payload: expect.objectContaining({ projectId: nextProjectId, updatedAt: 100 }),
      }),
    ]);
    await expect(
      mutate("documents.set_project", { id: rootId, projectId }, mutationId),
    ).resolves.toMatchObject({ deduplicated: true, seq: move.seq, result: move.result });

    await kernel.applyEntityBodySnapshot({
      entityId: rootId,
      entityType: "document",
      bodyKind: "body",
      title: "Root renamed",
      markdown: "Edited body",
      plainText: "Edited body",
      blockCount: 1,
      wordCount: 2,
      lastEditedBy: "member-2",
      lastEditedAt: 200,
    });

    const delta = await kernel.pull({ accountId: "owner", sinceSeq: move.seq });
    expect(delta).toMatchObject({
      mode: "delta",
      changes: [
        expect.objectContaining({
          payload: expect.objectContaining({
            id: rootId,
            title: "Root renamed",
            projectId: nextProjectId,
            lastEditedBy: "member-2",
            lastEditedAt: 200,
            updatedAt: 200,
          }),
        }),
      ],
    });
    // Sync delta carries tree & metadata ONLY (no `markdown`).
    expect(delta.mode === "delta" ? delta.changes[0]?.payload : undefined).not.toHaveProperty(
      "markdown",
    );

    // `documents.get` joins derived content from `document_contents`.
    await expect(
      kernel.query({ accountId: "owner", type: GET_DOCUMENT_QUERY, payload: rootId }),
    ).resolves.toMatchObject({
      id: rootId,
      title: "Root renamed",
      markdown: "Edited body",
      plainText: "Edited body",
      blockCount: 1,
      wordCount: 2,
    });

    // Invalid Document IDs at the query boundary map to `WorkspaceStoreError("INVALID_MUTATION")`, never raw `ZodError`.
    await expect(
      kernel.query({ accountId: "owner", type: GET_DOCUMENT_QUERY, payload: "not-a-uuid" }),
    ).rejects.toMatchObject({
      name: "WorkspaceStoreError",
      code: "INVALID_MUTATION",
    });

    const snapshot = await kernel.pull({ accountId: "owner", sinceSeq: 0 });
    expect(snapshot).toMatchObject({
      mode: "snapshot",
      collections: expect.arrayContaining([
        {
          collection: "documents",
          items: expect.arrayContaining([
            expect.objectContaining({ id: rootId, projectId: nextProjectId }),
            expect.objectContaining({ id: childId, parentId: rootId, projectId: null }),
            expect.objectContaining({ id: grandchildId, parentId: childId, projectId: null }),
          ]),
        },
      ]),
    });
    const syncedDocs =
      snapshot.mode === "snapshot"
        ? (snapshot.collections.find((c) => c.collection === DOCUMENTS_COLLECTION)?.items ?? [])
        : [];
    expect(syncedDocs.length).toBeGreaterThan(0);
    for (const row of syncedDocs) {
      expect(row).not.toHaveProperty("markdown");
    }
  } finally {
    store.close();
  }
});

it("creates multiple Documents in the same millisecond without short_id collision and rejects colliding short_ids", async () => {
  const store = openNodeSqliteStore(":memory:");
  const fixedNow = 1_765_700_000_000;
  const kernel = new WorkspaceStoreKernel({
    verifyOutgoing: true,
    store,
    now: () => fixedNow,
    modules: [createWorkspaceDocumentsModule()],
  });
  try {
    await kernel.applyRosterSnapshot({
      workspaceId: "workspace",
      workspaceKey: "DOC",
      rosterVersion: 1,
      deletedAt: null,
      members: [{ accountId: "owner", role: "owner" }],
    });

    const createdIds: string[] = [];
    for (let i = 0; i < 12; i += 1) {
      const id = createDocumentId(fixedNow);
      createdIds.push(id);
      await kernel.executeMutation({
        accountId: "owner",
        mutationId: crypto.randomUUID(),
        type: CREATE_DOCUMENT_MUTATION,
        payload: { id, title: `Doc ${String(i)}` },
      });
    }

    const listed = (await kernel.query({
      accountId: "owner",
      type: LIST_DOCUMENTS_QUERY,
      payload: null,
    })) as { shortId: string; sortKey: string }[];
    expect(listed).toHaveLength(12);
    expect(new Set(listed.map((d) => d.shortId)).size).toBe(12);
    for (let i = 1; i < listed.length; i += 1) {
      const prev = listed[i - 1];
      const curr = listed[i];
      expect(prev && curr ? prev.sortKey < curr.sortKey : false).toBe(true);
    }

    // A different UUID sharing the same last 12 hex digits must collide on `short_id`.
    const firstId = createdIds[0];
    expect(firstId).toBeDefined();
    const collidingId = `019b0000-0000-7000-8000-${documentShortIdFromId(firstId ?? "")}`;
    await expect(
      kernel.executeMutation({
        accountId: "owner",
        mutationId: crypto.randomUUID(),
        type: CREATE_DOCUMENT_MUTATION,
        payload: { id: collidingId, title: "Colliding" },
      }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
  } finally {
    store.close();
  }
});

it("upgrades existing v1 document_items through v4 without losing data and creates document_ indexes", async () => {
  const store = openNodeSqliteStore(":memory:");
  try {
    const documentsModule = createWorkspaceDocumentsModule();
    const { migrations } = documentsModule;
    if (!migrations || !("migrations" in migrations)) throw new Error("Expected a migration set");
    const historical: NamespaceMigrationSet = {
      ...migrations,
      migrations: migrations.migrations.filter(({ version }) => version === 1),
    };
    runNamespaceMigrations(store, [historical]);

    const parentId = "2ab836ba-b760-4385-bc12-19717943871d";
    const childId = "5b41ce4c-8184-4467-9895-c72df023d9b0";
    store.run(
      "INSERT INTO document_items VALUES (?, 'Overview', NULL, 'Project overview', 3, 4)",
      parentId,
    );
    store.run(
      "INSERT INTO document_items VALUES (?, 'Follow-up', ?, 'Follow-up notes', 5, 6)",
      childId,
      parentId,
    );

    const kernel = new WorkspaceStoreKernel({
      verifyOutgoing: true,
      store,
      modules: [documentsModule],
    });
    await kernel.applyRosterSnapshot(
      {
        workspaceId: "ws-1",
        workspaceKey: "PAY",
        rosterVersion: 1,
        deletedAt: null,
        members: [{ accountId: "owner-1", role: "owner" }],
      },
      { init: true },
    );

    const objects = listSchemaObjects(store).map(({ name }) => name);
    expect(objects.filter((name) => name.startsWith("document_items"))).toEqual([]);
    expect(objects).toEqual(
      expect.arrayContaining([
        "documents",
        "document_contents",
        "document_events",
        "document_parent_sort_idx",
        "document_short_id_idx",
        "document_project_idx",
        "document_deleted_at_idx",
        "document_delete_root_idx",
        "document_events_document_idx",
      ]),
    );

    // Sync snapshot carries metadata only; derived markdown lives in `document_contents`.
    const snapshot = await kernel.pull({ accountId: "owner-1", sinceSeq: 0 });
    expect(snapshot).toMatchObject({
      mode: "snapshot",
      collections: expect.arrayContaining([
        {
          collection: DOCUMENTS_COLLECTION,
          items: [
            expect.objectContaining({
              id: parentId,
              shortId: "19717943871d",
              title: "Overview",
              projectId: null,
            }),
            expect.objectContaining({
              id: childId,
              shortId: "c72df023d9b0",
              parentId,
              title: "Follow-up",
              projectId: null,
            }),
          ],
        },
      ]),
    });

    await expect(
      kernel.query({ accountId: "owner-1", type: GET_DOCUMENT_QUERY, payload: childId }),
    ).resolves.toMatchObject({
      id: childId,
      parentId,
      title: "Follow-up",
      markdown: "Follow-up notes",
    });
  } finally {
    store.close();
  }
});

it("keeps Document links while a Project is deleted and clears them on purge", async () => {
  const store = openNodeSqliteStore(":memory:");
  let now = 100;
  const projectId = "660a1cdc-c11b-4c1f-98ac-ba8c680e45f9";
  const documentId = "a186be71-700c-4b1b-bfc2-d6dc5e21da7d";
  const kernel = new WorkspaceStoreKernel({
    verifyOutgoing: true,
    store,
    now: () => now,
    modules: [createProjectsWorkspaceModule(), createWorkspaceDocumentsModule()],
  });
  const mutate = (type: string, payload: Record<string, unknown>) =>
    kernel.executeMutation({
      accountId: "owner",
      mutationId: crypto.randomUUID(),
      type,
      payload,
    });
  try {
    await kernel.applyRosterSnapshot({
      workspaceId: "workspace",
      workspaceKey: "PAY",
      rosterVersion: 1,
      deletedAt: null,
      members: [{ accountId: "owner", role: "owner", name: "Ada" }],
    });
    await mutate(CREATE_PROJECT_MUTATION, { id: projectId, name: "Payments" });
    await mutate(CREATE_DOCUMENT_MUTATION, { id: documentId, title: "Payment notes", projectId });

    await mutate(DELETE_PROJECT_MUTATION, { id: projectId });
    await mutate(RESTORE_PROJECT_MUTATION, { id: projectId });
    expect(await kernel.pull({ accountId: "owner", sinceSeq: 0 })).toMatchObject({
      mode: "snapshot",
      collections: expect.arrayContaining([
        {
          collection: DOCUMENTS_COLLECTION,
          items: [expect.objectContaining({ id: documentId, projectId })],
        },
      ]),
    });

    const deletedAgain = await mutate(DELETE_PROJECT_MUTATION, { id: projectId });
    now += 31 * 86_400_000;
    await kernel.onAlarm();
    expect(await kernel.pull({ accountId: "owner", sinceSeq: deletedAgain.seq })).toMatchObject({
      mode: "delta",
      changes: expect.arrayContaining([
        expect.objectContaining({
          collection: DOCUMENTS_COLLECTION,
          payload: expect.objectContaining({ id: documentId, projectId: null }),
        }),
        expect.objectContaining({
          collection: PROJECTS_COLLECTION,
          entityId: projectId,
          op: "delete",
        }),
      ]),
    });
  } finally {
    store.close();
  }
});
