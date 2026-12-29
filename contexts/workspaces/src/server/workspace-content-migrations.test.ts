import {
  listSchemaObjects,
  openNodeSqliteStore,
  runNamespaceMigrations,
  type NamespaceMigrationSet,
} from "@sigo/sqlite-store";
import { expect, it } from "vitest";

import { createProjectsWorkspaceModule } from "./workspace-projects.ts";
import { WorkspaceStoreKernel } from "./workspace-store-kernel.ts";

it("upgrades existing Projects to their collection tables without losing data", async () => {
  const store = openNodeSqliteStore(":memory:");
  try {
    const modules = [createProjectsWorkspaceModule()];
    const historical: NamespaceMigrationSet[] = modules.map(({ migrations }) => {
      if (!migrations || !("migrations" in migrations)) throw new Error("Expected a migration set");
      return {
        ...migrations,
        migrations: migrations.migrations.filter(({ version }) => version === 1),
      };
    });
    runNamespaceMigrations(store, historical);

    const projectId = "660a1cdc-c11b-4c1f-98ac-ba8c680e45f9";
    const collidingId = "660a1cdc-c11b-4c1f-98ac-ba8c680e45fa";
    const reservedId = "00000000-0000-4000-8000-000000000000";
    store.run(
      `INSERT INTO project_items VALUES (?, 'Payments', 'Improved checkout', NULL, 'planned',
        'owner-1', '2026-12-31', '["github.com/acme/pay"]', 1, 2)`,
      projectId,
    );
    for (const id of [collidingId, reservedId]) {
      store.run(
        `INSERT INTO project_items VALUES (?, 'Another Project', '', NULL, 'planned',
          NULL, NULL, '[]', 1, 2)`,
        id,
      );
    }
    const originalProjects = store.all("SELECT * FROM project_items ORDER BY id");

    const kernel = new WorkspaceStoreKernel({ verifyOutgoing: true, store, modules });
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
    expect(objects.filter((name) => name.startsWith("project_items"))).toEqual([]);
    expect(
      store.all(`SELECT id, name, summary, icon, status, lead_account_id, target_date,
      repositories, created_at, updated_at FROM projects ORDER BY id`),
    ).toEqual(originalProjects);
    expect(await kernel.pull({ accountId: "owner-1", sinceSeq: 0 })).toMatchObject({
      mode: "snapshot",
      collections: expect.arrayContaining([
        {
          collection: "projects",
          items: expect.arrayContaining([
            expect.objectContaining({
              id: projectId,
              shortId: "660a1cdcc11b",
              name: "Payments",
              color: "tile-1",
              briefMarkdown: "",
              createdBy: null,
              startedAt: null,
              closedAt: null,
              deletedAt: null,
              deletedBy: null,
              deletedByName: null,
            }),
            expect.objectContaining({ id: reservedId, shortId: "000000000000" }),
            expect.objectContaining({ id: collidingId, shortId: "000000000001" }),
          ]),
        },
        {
          collection: "project_events",
          items: [],
        },
      ]),
    });
    await expect(
      kernel.executeMutation({
        accountId: "owner-1",
        mutationId: "collision",
        type: "projects.create",
        payload: { id: "660a1cdc-c11b-4c1f-98ac-ba8c680e45fb", name: "Collision" },
      }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
  } finally {
    store.close();
  }
});
