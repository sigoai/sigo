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

import { CREATE_DOCUMENT_MUTATION, DOCUMENTS_COLLECTION } from "../contract.ts";
import { createWorkspaceDocumentsModule } from "./workspace-documents.ts";

it("moves a Document tree by mutating only its root and preserves the association on body edits", async () => {
  const store = openNodeSqliteStore(":memory:");
  let now = 100;
  const kernel = new WorkspaceStoreKernel({
    store,
    now: () => now,
    modules: [createProjectsWorkspaceModule(), createWorkspaceDocumentsModule()],
  });
  const projectId = crypto.randomUUID();
  const nextProjectId = crypto.randomUUID();
  const rootId = crypto.randomUUID();
  const childId = crypto.randomUUID();
  const grandchildId = crypto.randomUUID();

  const mutate = (type: string, payload: unknown, mutationId = crypto.randomUUID()) =>
    kernel.executeMutation({ accountId: "owner", type, payload, mutationId });

  try {
    await kernel.applyRosterSnapshot({
      workspaceId: "workspace",
      workspaceKey: "DOC",
      rosterVersion: 1,
      deletedAt: null,
      members: [{ accountId: "owner", role: "owner" }],
    });
    await mutate("projects.create", { id: projectId, name: "One" });
    await mutate("projects.create", { id: nextProjectId, name: "Two" });
    await expect(
      mutate("documents.create", { id: rootId, title: "Root", projectId }),
    ).resolves.toMatchObject({ result: { document: { projectId } } });
    await mutate("documents.create", { id: childId, title: "Child", parentId: rootId });
    await mutate("documents.create", {
      id: grandchildId,
      title: "Grandchild",
      parentId: childId,
    });
    await expect(
      mutate("documents.create", {
        id: crypto.randomUUID(),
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
      markdown: "Edited body",
    });
    await expect(kernel.pull({ accountId: "owner", sinceSeq: move.seq })).resolves.toMatchObject({
      mode: "delta",
      changes: [
        expect.objectContaining({
          payload: expect.objectContaining({
            id: rootId,
            projectId: nextProjectId,
            updatedAt: 200,
            markdown: "Edited body",
          }),
        }),
      ],
    });
    await expect(kernel.pull({ accountId: "owner", sinceSeq: 0 })).resolves.toMatchObject({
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
  } finally {
    store.close();
  }
});

it("upgrades existing v1 document_items to the documents collection table without losing data", async () => {
  const store = openNodeSqliteStore(":memory:");
  try {
    const documentsModule = createWorkspaceDocumentsModule();
    if (!documentsModule.migrations) throw new Error("Expected a migration set");
    const historical: NamespaceMigrationSet = {
      ...documentsModule.migrations,
      migrations: documentsModule.migrations.migrations.filter(({ version }) => version === 1),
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
    const originalDocuments = store.all("SELECT * FROM document_items ORDER BY id");

    const kernel = new WorkspaceStoreKernel({ store, modules: [documentsModule] });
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
    expect(
      store.all(`SELECT id, title, parent_id, markdown, created_at, updated_at
      FROM documents ORDER BY id`),
    ).toEqual(originalDocuments);
    expect(() => store.run("DELETE FROM documents WHERE id = ?", parentId)).toThrow(
      "FOREIGN KEY constraint failed",
    );
    expect(await kernel.pull({ accountId: "owner-1", sinceSeq: 0 })).toMatchObject({
      mode: "snapshot",
      collections: expect.arrayContaining([
        {
          collection: DOCUMENTS_COLLECTION,
          items: [
            expect.objectContaining({ id: parentId, title: "Overview", projectId: null }),
            expect.objectContaining({
              id: childId,
              parentId,
              markdown: "Follow-up notes",
              projectId: null,
            }),
          ],
        },
      ]),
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
