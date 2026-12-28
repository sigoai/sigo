import { openNodeSqliteStore, runNamespaceMigrations } from "@sigo/sqlite-store";
import {
  DEFAULT_TASK_VIEW_DEFINITION,
  TASK_VIEWS_COLLECTION,
  taskViewRowSchema,
} from "@sigo/tasks/contract";
import { createTasksWorkspaceModule, TASKS_DO_MIGRATIONS } from "@sigo/tasks/server";
import { WORKSPACE_STORE_KERNEL_MIGRATIONS, WorkspaceStoreKernel } from "@sigo/workspaces/server";

// Seed the historical definition and read it through the same snapshot boundary as the Web client.
export async function migratedView(accountId: string) {
  const store = openNodeSqliteStore(":memory:");
  try {
    runNamespaceMigrations(store, [
      {
        ...WORKSPACE_STORE_KERNEL_MIGRATIONS,
        migrations: WORKSPACE_STORE_KERNEL_MIGRATIONS.migrations.slice(0, 7),
      },
      { ...TASKS_DO_MIGRATIONS, migrations: TASKS_DO_MIGRATIONS.migrations.slice(0, 30) },
    ]);
    store.run(`INSERT INTO ws_meta (key, value) VALUES
      ('workspace_id', 'ws-1'), ('workspace_key', 'PAY'), ('roster_version', '1'), ('seq', '2')`);
    store.run(
      `INSERT INTO ws_roster (account_id, role, display_name, updated_at)
      VALUES (?, 'owner', 'Leen', 1)`,
      accountId,
    );
    store.run(
      `INSERT INTO task_views VALUES ('view', 'My queue', 'workspace', ?, 'aV', ?, ?, 1, 1, NULL)`,
      JSON.stringify({
        ...DEFAULT_TASK_VIEW_DEFINITION,
        filters: { ownerIds: ["me"] },
        grouping: "owner",
      }),
      accountId,
      accountId,
    );
    const kernel = new WorkspaceStoreKernel({ store, modules: [createTasksWorkspaceModule()] });
    const snapshot = await kernel.pull({ accountId, sinceSeq: 0 });
    if (snapshot.mode !== "snapshot") throw new Error("Expected a Workspace snapshot");
    return taskViewRowSchema.parse(
      snapshot.collections.find((c) => c.collection === TASK_VIEWS_COLLECTION)?.items[0],
    );
  } finally {
    store.close();
  }
}
