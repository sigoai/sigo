import { openNodeSqliteStore, runNamespaceMigrations } from "@sigo/sqlite-store";
import { WorkspaceStoreKernel } from "@sigo/workspaces/server";
import { expect, it } from "vitest";

import { RESTORE_TASK_MUTATION } from "./contract.ts";
import { createTasksWorkspaceModule } from "./server.ts";
import { TASKS_DO_MIGRATIONS } from "./server/migrations.ts";

it("upgrades nested Tasks with deleted ancestors, preserving Project and sibling order", async () => {
  const store = openNodeSqliteStore(":memory:");
  try {
    runNamespaceMigrations(store, [
      { ...TASKS_DO_MIGRATIONS, migrations: TASKS_DO_MIGRATIONS.migrations.slice(0, 6) },
    ]);
    store.run(`
      INSERT INTO tasks (id, number, title, created_by, created_at, updated_at,
                         project_id, parent_task_id, deleted_at)
      VALUES ('root', 1, 'Root', 'ada', 1, 1, 'project', NULL, NULL),
             ('removed', 2, 'Deleted', 'ada', 1, 1, NULL, 'root', 2),
             ('promoted', 3, 'Promoted', 'ada', 1, 1, NULL, 'removed', NULL),
             ('second', 10, 'Second', 'ada', 1, 1, NULL, 'promoted', NULL),
             ('first', 9, 'First', 'ada', 1, 1, NULL, 'promoted', NULL)
    `);
    store.run(`
      INSERT INTO task_comments (id, task_id, body, author_id, created_at)
      VALUES ('comment', 'first', 'Keep this comment', 'ada', 1)
    `);

    const kernel = new WorkspaceStoreKernel({
      store,
      now: () => 10,
      modules: [createTasksWorkspaceModule()],
    });
    await kernel.applyRosterSnapshot({
      workspaceId: "workspace",
      workspaceKey: "PAY",
      rosterVersion: 1,
      deletedAt: null,
      members: [{ accountId: "ada", role: "owner", name: "Ada" }],
    });

    expect(
      store.get(`
      SELECT parent_task_id, sort_key, project_id FROM tasks WHERE id = 'promoted'
    `),
    ).toEqual({ parent_task_id: null, sort_key: null, project_id: "project" });
    expect(store.get("SELECT delete_root_id FROM tasks WHERE id = 'removed'")).toEqual({
      delete_root_id: "removed",
    });
    expect(
      store.all(`
      SELECT id FROM tasks WHERE parent_task_id = 'promoted' ORDER BY sort_key
    `),
    ).toEqual([{ id: "first" }, { id: "second" }]);
    expect(store.get("SELECT body FROM task_comments WHERE id = 'comment'")).toEqual({
      body: "Keep this comment",
    });
    await expect(
      kernel.executeMutation({
        accountId: "ada",
        mutationId: "restore-legacy",
        type: RESTORE_TASK_MUTATION,
        payload: { id: "removed" },
      }),
    ).resolves.toMatchObject({
      result: {
        task: { id: "removed", parentTaskId: "root", projectId: "project", deletedAt: null },
      },
    });
    expect(store.get("SELECT delete_root_id FROM tasks WHERE id = 'removed'")).toEqual({
      delete_root_id: null,
    });
  } finally {
    store.close();
  }
});
