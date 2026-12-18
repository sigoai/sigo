import { openNodeSqliteStore, runNamespaceMigrations } from "@sigo/sqlite-store";
import { WORKSPACE_STORE_KERNEL_MIGRATIONS, WorkspaceStoreKernel } from "@sigo/workspaces/server";
import { describe, expect, it } from "vitest";

import {
  DEFAULT_TASK_STATUSES,
  TASK_STATUSES_COLLECTION,
  TASKS_COLLECTION,
  TASK_STATUS_ROLES,
  TASK_STATUS_ROLE_CATEGORIES,
  isTaskStatusRoleAllowedInCategory,
  taskStatusRowSchema,
  type TaskStatusRow,
} from "./contract.ts";
import { createTasksWorkspaceModule } from "./server.ts";
import { TASKS_DO_MIGRATIONS } from "./server/migrations.ts";

const NOOP_ALARM_SCHEDULER = {
  setAlarm: async () => {},
  deleteAlarm: async () => {},
  getAlarm: async () => null,
};

function createHarness() {
  const store = openNodeSqliteStore(":memory:");
  const kernel = new WorkspaceStoreKernel({
    store,
    modules: [createTasksWorkspaceModule()],
    now: () => 1_700_000_000_000,
    alarmScheduler: NOOP_ALARM_SCHEDULER,
  });
  return { store, kernel };
}

describe("Task status storage model", () => {
  it("seeds new Workspaces with 8 statuses, 7 uniquely held roles, and default colors", async () => {
    const h = createHarness();
    try {
      await h.kernel.applyRosterSnapshot(
        {
          workspaceId: "ws-1",
          workspaceKey: "PAY",
          rosterVersion: 1,
          deletedAt: null,
          members: [{ accountId: "owner-1", role: "owner", name: "Ada" }],
        },
        { init: true },
      );
      const pull = await h.kernel.pull({ accountId: "owner-1", sinceSeq: 0 });
      expect(pull.mode).toBe("snapshot");
      if (pull.mode !== "snapshot") throw new Error("Expected snapshot");
      const rawStatuses = pull.collections.find(
        (collection) => collection.collection === TASK_STATUSES_COLLECTION,
      )?.items;
      const statuses = (rawStatuses ?? []).map((raw) => taskStatusRowSchema.parse(raw));
      expect(statuses).toHaveLength(8);
      expect(statuses.map((status) => status.id)).toEqual(
        DEFAULT_TASK_STATUSES.map((status) => status.id),
      );
      expect(Object.fromEntries(statuses.map((status) => [status.id, status.color]))).toEqual({
        status_backlog: "label-gray",
        status_planned: "label-gray",
        status_in_progress: "label-yellow",
        status_in_review: "label-blue",
        status_changes_requested: "label-red",
        status_accepted: "label-green",
        status_canceled: "label-gray",
        status_duplicate: "label-gray",
      });

      const holders = new Map<string, TaskStatusRow>();
      for (const status of statuses) {
        for (const role of status.roles) {
          expect(holders.has(role)).toBe(false);
          holders.set(role, status);
          expect(TASK_STATUS_ROLE_CATEGORIES[role]).toContain(status.category);
          expect(isTaskStatusRoleAllowedInCategory(role, status.category)).toBe(true);
        }
      }
      expect([...holders.keys()].sort()).toEqual([...TASK_STATUS_ROLES].sort());
      expect(Object.fromEntries([...holders].map(([role, status]) => [role, status.id]))).toEqual({
        new_task: "status_planned",
        work_started: "status_in_progress",
        review_requested: "status_in_review",
        changes_requested: "status_changes_requested",
        accepted: "status_accepted",
        canceled: "status_canceled",
        duplicate: "status_duplicate",
      });
      for (const status of statuses) {
        expect(status.nameKey).toBe(status.name.toLowerCase());
        expect(status.description).toBe("");
        expect(status.mergedIntoId).toBeNull();
        expect(status.deletedAt).toBeNull();
      }
    } finally {
      h.store.close();
    }
  });

  it("migrates an existing legacy Workspace once, preserving Tasks and status ids", async () => {
    const store = openNodeSqliteStore(":memory:");
    try {
      const historicalTasks = {
        ...TASKS_DO_MIGRATIONS,
        migrations: TASKS_DO_MIGRATIONS.migrations.filter(({ version }) => version < 21),
      };
      runNamespaceMigrations(store, [WORKSPACE_STORE_KERNEL_MIGRATIONS, historicalTasks]);
      store.run(
        `INSERT INTO ws_meta (key, value) VALUES
           ('workspace_id', 'ws-1'), ('workspace_key', 'PAY'), ('roster_version', '1')`,
      );
      store.run(
        `INSERT INTO ws_roster (account_id, role, display_name, updated_at)
         VALUES ('owner-1', 'owner', 'Ada', 1)`,
      );

      const legacyRows = [
        ...DEFAULT_TASK_STATUSES.map((status) => ({
          id: status.id,
          name: status.name,
          category: status.category,
          position: status.position,
          anchor: status.anchor,
          is_default: status.isDefault ? 1 : 0,
          created_at: 100,
        })),
        {
          id: "status_qa",
          name: "  ＱＡ   Review ",
          category: "started",
          position: 3,
          anchor: null,
          is_default: 0,
          created_at: 200,
        },
      ];
      for (const row of legacyRows) {
        store.run(
          `INSERT INTO task_statuses (id, name, category, position, anchor, is_default, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
          row.id,
          row.name,
          row.category,
          row.position,
          row.anchor,
          row.is_default,
          row.created_at,
        );
      }
      store.run(
        `INSERT INTO tasks (
           id, number, title, status_id, priority, owner_id, due_date,
           description_markdown, description_source, project_id, parent_task_id,
           sort_key, created_by, created_at, updated_at
         ) VALUES ('task-1', 1, 'Legacy task', 'status_in_progress', 'none', NULL, NULL,
           '', 'client', NULL, NULL, NULL, 'owner-1', 150, 150)`,
      );
      expect(
        store.all("SELECT name FROM pragma_table_info('task_statuses')").map((row) => row["name"]),
      ).not.toContain("name_key");

      const kernel = new WorkspaceStoreKernel({
        store,
        modules: [createTasksWorkspaceModule()],
        now: () => 1_700_000_000_000,
        alarmScheduler: NOOP_ALARM_SCHEDULER,
      });
      const pull = await kernel.pull({ accountId: "owner-1", sinceSeq: 0 });
      expect(pull.mode).toBe("snapshot");
      if (pull.mode !== "snapshot") throw new Error("Expected snapshot");
      const statuses = (
        pull.collections.find((collection) => collection.collection === TASK_STATUSES_COLLECTION)
          ?.items ?? []
      ).map((raw) => taskStatusRowSchema.parse(raw));
      const statusById = new Map(statuses.map((status) => [status.id, status]));
      expect(statusById.size).toBe(9);

      const roles = new Map<string, string>();
      for (const status of statuses) {
        for (const role of status.roles) roles.set(role, status.id);
      }
      expect(Object.fromEntries(roles)).toEqual({
        new_task: "status_planned",
        work_started: "status_in_progress",
        review_requested: "status_in_review",
        changes_requested: "status_changes_requested",
        accepted: "status_accepted",
        canceled: "status_canceled",
        duplicate: "status_duplicate",
      });
      expect(statusById.get("status_in_progress")).toMatchObject({
        color: "label-yellow",
        anchor: "in_progress",
        isDefault: false,
        mergedIntoId: null,
        deletedAt: null,
        createdAt: 100,
      });
      expect(statusById.get("status_planned")).toMatchObject({
        color: "label-gray",
        anchor: null,
        isDefault: true,
        roles: ["new_task"],
      });
      expect(statusById.get("status_accepted")).toMatchObject({
        color: "label-green",
        anchor: "accepted",
        roles: ["accepted"],
      });
      expect(statusById.get("status_canceled")).toMatchObject({ color: "label-gray" });
      expect(statusById.get("status_qa")).toMatchObject({
        nameKey: "qa review",
        color: "label-gray",
        roles: [],
        anchor: null,
        isDefault: false,
        description: "",
        createdAt: 200,
        updatedAt: 200,
      });
      const tasks = (
        pull.collections.find((collection) => collection.collection === TASKS_COLLECTION)?.items ??
        []
      ).map((raw) => raw as { statusId: string });
      expect(tasks).toHaveLength(1);
      expect(tasks[0]?.statusId).toBe("status_in_progress");

      // Legacy columns are still present until SIGO-1074 removes them.
      const columns = store
        .all("SELECT name FROM pragma_table_info('task_statuses')")
        .map((row) => row["name"]);
      expect(columns).toEqual(
        expect.arrayContaining(["anchor", "is_default", "name_key", "color"]),
      );

      // Re-running startup migrations and reading again is idempotent.
      const secondKernel = new WorkspaceStoreKernel({
        store,
        modules: [createTasksWorkspaceModule()],
        now: () => 1_800_000_000_000,
        alarmScheduler: NOOP_ALARM_SCHEDULER,
      });
      expect(secondKernel.ensureMigrated()).toBeUndefined();
      const secondPull = await secondKernel.pull({ accountId: "owner-1", sinceSeq: 0 });
      if (secondPull.mode !== "snapshot") throw new Error("Expected snapshot");
      const secondStatuses = (
        secondPull.collections.find(
          (collection) => collection.collection === TASK_STATUSES_COLLECTION,
        )?.items ?? []
      ).map((raw) => taskStatusRowSchema.parse(raw));
      expect(secondStatuses).toEqual(statuses);
      expect(
        runNamespaceMigrations(
          store,
          [
            {
              ...TASKS_DO_MIGRATIONS,
              migrations: TASKS_DO_MIGRATIONS.migrations.slice(-1),
            },
          ],
          { allowUnregisteredObjects: true },
        ).applied,
      ).toEqual([]);
    } finally {
      store.close();
    }
  });
});
