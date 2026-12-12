import {
  listSchemaObjects,
  openNodeSqliteStore,
  runNamespaceMigrations,
  type NamespaceMigrationSet,
} from "@sigo/sqlite-store";
import { expect, it } from "vitest";

import { createWorkspaceDocumentsModule } from "./workspace-documents.ts";
import { createProjectsWorkspaceModule } from "./workspace-projects.ts";
import { WorkspaceStoreKernel } from "./workspace-store-kernel.ts";

it("upgrades existing Projects and Documents to their collection tables without losing data", async () => {
  const store = openNodeSqliteStore(":memory:");
  try {
    const modules = [createProjectsWorkspaceModule(), createWorkspaceDocumentsModule()];
    const historical: NamespaceMigrationSet[] = modules.map(({ migrations }) => {
      if (!migrations) throw new Error("Expected a migration set");
      return {
        ...migrations,
        migrations: migrations.migrations.filter(({ version }) => version === 1),
      };
    });
    runNamespaceMigrations(store, historical);

    const projectId = "660a1cdc-c11b-4c1f-98ac-ba8c680e45f9";
    const parentId = "2ab836ba-b760-4385-bc12-19717943871d";
    const childId = "5b41ce4c-8184-4467-9895-c72df023d9b0";
    store.run(
      `INSERT INTO project_items VALUES (?, 'Payments', 'Improved checkout', NULL, 'planned',
        'owner-1', '2026-12-31', '["github.com/acme/pay"]', 1, 2)`,
      projectId,
    );
    store.run(
      "INSERT INTO document_items VALUES (?, 'Overview', NULL, 'Project overview', 3, 4)",
      parentId,
    );
    store.run(
      "INSERT INTO document_items VALUES (?, 'Follow-up', ?, 'Follow-up notes', 5, 6)",
      childId,
      parentId,
    );
    const originalProjects = store.all("SELECT * FROM project_items");
    const originalDocuments = store.all("SELECT * FROM document_items ORDER BY id");

    const kernel = new WorkspaceStoreKernel({ store, modules });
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
    expect(objects).toContain("project_lead_idx");
    expect(objects.filter((name) => /^(project|document)_items/.test(name))).toEqual([]);
    expect(store.all("SELECT * FROM projects")).toEqual(originalProjects);
    expect(store.all("SELECT * FROM documents ORDER BY id")).toEqual(originalDocuments);
    expect(() => store.run("DELETE FROM documents WHERE id = ?", parentId)).toThrow(
      "FOREIGN KEY constraint failed",
    );
    expect(await kernel.pull({ accountId: "owner-1", sinceSeq: 0 })).toMatchObject({
      mode: "snapshot",
      collections: expect.arrayContaining([
        {
          collection: "projects",
          items: [expect.objectContaining({ id: projectId, name: "Payments" })],
        },
        {
          collection: "documents",
          items: [
            expect.objectContaining({ id: parentId, title: "Overview" }),
            expect.objectContaining({ id: childId, parentId, markdown: "Follow-up notes" }),
          ],
        },
      ]),
    });
  } finally {
    store.close();
  }
});
