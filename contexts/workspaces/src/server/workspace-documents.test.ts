import { openNodeSqliteStore } from "@sigo/sqlite-store";
import { expect, it } from "vitest";

import { createWorkspaceDocumentsModule } from "./workspace-documents.ts";
import { createProjectsWorkspaceModule } from "./workspace-projects.ts";
import { WorkspaceStoreKernel } from "./workspace-store-kernel.ts";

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
