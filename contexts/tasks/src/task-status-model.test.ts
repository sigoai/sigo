import { openNodeSqliteStore, runNamespaceMigrations } from "@sigo/sqlite-store";
import { WORKSPACE_STORE_KERNEL_MIGRATIONS, WorkspaceStoreKernel } from "@sigo/workspaces/server";
import { describe, expect, it } from "vitest";

import {
  CREATE_TASK_MUTATION,
  DEFAULT_TASK_STATUSES,
  LIST_TASK_EVENTS_QUERY,
  MARKED_ACCEPTED_WITHOUT_REVIEW_NOTE,
  TASK_STATUSES_COLLECTION,
  TASKS_COLLECTION,
  TASK_STATUS_ROLES,
  TASK_STATUS_ROLE_CATEGORIES,
  UPDATE_TASK_MUTATION,
  createTaskResultSchema,
  findTaskStatusByRole,
  isTaskStatusRoleAllowedInCategory,
  listTaskEventsResultSchema,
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

const FINAL_TASK_STATUS_COLUMNS = [
  "category",
  "color",
  "created_at",
  "created_by",
  "deleted_at",
  "description",
  "id",
  "merged_into_id",
  "name",
  "name_key",
  "position",
  "updated_at",
  "updated_by",
];

function taskStatusColumns(store: ReturnType<typeof openNodeSqliteStore>): string[] {
  return store
    .all("SELECT name FROM pragma_table_info('task_statuses')")
    .map((row) => row["name"])
    .filter((name): name is string => typeof name === "string")
    .sort();
}

function createHarness() {
  const store = openNodeSqliteStore(":memory:");
  const kernel = new WorkspaceStoreKernel({
    verifyOutgoing: true,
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
      expect(taskStatusColumns(h.store)).toEqual(FINAL_TASK_STATUS_COLUMNS);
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

      // Historical v2 column order: id, name, category, position, legacy slot, default flag, created_at.
      const legacyStatusFields: Readonly<
        Record<string, readonly [legacySlot: string | null, defaultFlag: number]>
      > = {
        status_backlog: [null, 0],
        status_planned: [null, 1],
        status_in_progress: ["in_progress", 0],
        status_in_review: ["in_review", 0],
        status_changes_requested: ["changes_requested", 0],
        status_accepted: ["accepted", 0],
        status_canceled: ["canceled", 0],
        status_duplicate: ["duplicate", 0],
      };
      const legacyRows = [
        ...DEFAULT_TASK_STATUSES.map((status) => {
          const [legacySlot, defaultFlag] = legacyStatusFields[status.id] ?? [null, 0];
          return {
            id: status.id,
            name: status.name,
            category: status.category,
            position: status.position,
            legacySlot,
            defaultFlag,
            createdAt: 100,
          };
        }),
        {
          id: "status_qa",
          name: "  ＱＡ   Review ",
          category: "started",
          position: 3,
          legacySlot: null,
          defaultFlag: 0,
          createdAt: 200,
        },
      ];
      for (const row of legacyRows) {
        store.run(
          "INSERT INTO task_statuses VALUES (?, ?, ?, ?, ?, ?, ?)",
          row.id,
          row.name,
          row.category,
          row.position,
          row.legacySlot,
          row.defaultFlag,
          row.createdAt,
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
        verifyOutgoing: true,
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
        roles: ["work_started"],
        mergedIntoId: null,
        deletedAt: null,
        createdAt: 100,
      });
      expect(statusById.get("status_planned")).toMatchObject({
        color: "label-gray",
        roles: ["new_task"],
      });
      expect(statusById.get("status_accepted")).toMatchObject({
        color: "label-green",
        roles: ["accepted"],
      });
      expect(statusById.get("status_canceled")).toMatchObject({ color: "label-gray" });
      expect(statusById.get("status_qa")).toMatchObject({
        nameKey: "qa review",
        color: "label-gray",
        roles: [],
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

      // Legacy columns are dropped from storage after the upgrade.
      expect(taskStatusColumns(store)).toEqual(FINAL_TASK_STATUS_COLUMNS);

      // Re-running startup migrations and reading again is idempotent.
      const secondKernel = new WorkspaceStoreKernel({
        verifyOutgoing: true,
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

  it("renames the untouched default statuses once and sends synced clients a snapshot", async () => {
    const seed = [
      ["status_planned", "Planned", "planned", "unstarted"],
      ["status_accepted", "Accepted", "accepted", "completed"],
    ] as const;
    const cases = [
      { edit: "", names: ["Todo", "Done"], mode: "snapshot" },
      {
        edit: "UPDATE task_statuses SET name = 'Next', name_key = 'next' WHERE id = 'status_planned'",
        names: ["Next", "Done"],
        mode: "snapshot",
      },
      {
        edit: `INSERT INTO task_statuses (id, name, name_key, category, position, created_at)
               VALUES ('status_own', 'todo', 'todo', 'unstarted', 1, 1),
                      ('status_shipped', 'DONE', 'done', 'completed', 1, 1)`,
        names: ["Planned", "Accepted"],
        mode: "delta",
      },
      {
        edit: "UPDATE task_statuses SET deleted_at = 1 WHERE id = 'status_accepted'",
        names: ["Todo", "Accepted"],
        mode: "snapshot",
      },
    ] as const;
    for (const { edit, names, mode } of cases) {
      const store = openNodeSqliteStore(":memory:");
      try {
        runNamespaceMigrations(store, [
          WORKSPACE_STORE_KERNEL_MIGRATIONS,
          {
            ...TASKS_DO_MIGRATIONS,
            migrations: TASKS_DO_MIGRATIONS.migrations.filter(({ version }) => version < 42),
          },
        ]);
        store.run(
          `INSERT INTO ws_meta (key, value) VALUES
             ('workspace_id', 'ws-1'), ('workspace_key', 'PAY'), ('roster_version', '1')`,
        );
        store.run("INSERT OR REPLACE INTO ws_meta (key, value) VALUES ('seq', '5')");
        store.run(
          `INSERT INTO ws_roster (account_id, role, display_name, updated_at)
           VALUES ('owner-1', 'owner', 'Ada', 1)`,
        );
        for (const [id, name, nameKey, category] of seed) {
          store.run(
            `INSERT OR REPLACE INTO task_statuses (id, name, name_key, category, position, created_at)
             VALUES (?, ?, ?, ?, 0, 1)`,
            id,
            name,
            nameKey,
            category,
          );
        }
        if (edit) store.run(edit);

        const kernel = new WorkspaceStoreKernel({
          verifyOutgoing: true,
          store,
          modules: [createTasksWorkspaceModule()],
          now: () => 1_700_000_000_000,
          alarmScheduler: NOOP_ALARM_SCHEDULER,
        });
        const pull = await kernel.pull({ accountId: "owner-1", sinceSeq: 5 });
        expect(pull.mode).toBe(mode);
        expect(
          seed.map(
            ([id]) => store.get("SELECT name FROM task_statuses WHERE id = ?", id)?.["name"],
          ),
        ).toEqual(names);
      } finally {
        store.close();
      }
    }
  });

  it("normalizes over-limit and colliding legacy status names within the 50-code-point contract", async () => {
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
        ["status_planned", "Planned", "unstarted", 0, null, 1, 100],
        ["status_long", "a".repeat(64), "started", 0, null, 0, 100],
        ["status_collision_a", `${"b".repeat(50)} one`, "started", 1, null, 0, 100],
        ["status_collision_b", `${"b".repeat(50)} two`, "started", 2, null, 0, 100],
        ["status_dup_a", "QA", "backlog", 0, null, 0, 100],
        ["status_dup_b", "ｑａ", "backlog", 1, null, 0, 100],
      ] as const;
      for (const row of legacyRows) {
        store.run(
          "INSERT INTO task_statuses VALUES (?, ?, ?, ?, ?, ?, ?)",
          row[0],
          row[1],
          row[2],
          row[3],
          row[4],
          row[5],
          row[6],
        );
      }

      const kernel = new WorkspaceStoreKernel({
        verifyOutgoing: true,
        store,
        modules: [createTasksWorkspaceModule()],
        now: () => 1_700_000_000_000,
        alarmScheduler: NOOP_ALARM_SCHEDULER,
      });
      const pull = await kernel.pull({ accountId: "owner-1", sinceSeq: 0 });
      if (pull.mode !== "snapshot") throw new Error("Expected snapshot");
      const statuses = (
        pull.collections.find((collection) => collection.collection === TASK_STATUSES_COLLECTION)
          ?.items ?? []
      ).map((raw) => taskStatusRowSchema.parse(raw));
      const byId = new Map(statuses.map((status) => [status.id, status]));
      expect(byId.get("status_planned")?.name).toBe("Todo");
      expect(byId.get("status_long")?.name).toBe("a".repeat(50));
      expect(byId.get("status_long")?.nameKey).toBe("a".repeat(50));
      expect(byId.get("status_collision_a")?.name).toBe("b".repeat(50));
      expect(byId.get("status_collision_b")?.name).toBe(`${"b".repeat(46)} (2)`);
      expect(byId.get("status_dup_a")?.name).toBe("QA");
      expect(byId.get("status_dup_b")?.name).toBe("ｑａ (2)");
      const live = statuses.filter(
        (status) => status.deletedAt === null && status.mergedIntoId === null,
      );
      expect(new Set(live.map((status) => status.nameKey)).size).toBe(live.length);
      for (const status of statuses) {
        expect(Array.from(status.name).length).toBeLessThanOrEqual(50);
      }

      const updated = await kernel.executeMutation({
        accountId: "owner-1",
        mutationId: "update-long",
        type: "taskStatuses.update",
        payload: { id: "status_long", description: "Still editable" },
      });
      expect(updated.result).toMatchObject({
        status: { id: "status_long", name: "a".repeat(50), description: "Still editable" },
      });
    } finally {
      store.close();
    }
  });

  it("routes new Tasks and completed acceptance by role when status ids and names change", async () => {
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
      const customStatuses = [
        {
          id: "status_todo",
          name: "Queued",
          nameKey: "queued",
          color: "label-teal",
          category: "unstarted",
          position: 0,
          roles: ["new_task"],
        },
        {
          id: "status_doing",
          name: "Doing",
          nameKey: "doing",
          color: "label-yellow",
          category: "started",
          position: 0,
          roles: ["work_started"],
        },
        {
          id: "status_shipped",
          name: "Shipped",
          nameKey: "shipped",
          color: "label-green",
          category: "completed",
          position: 0,
          roles: ["accepted"],
        },
        {
          id: "status_wontfix",
          name: "Stopped",
          nameKey: "stopped",
          color: "label-red",
          category: "canceled",
          position: 0,
          roles: ["canceled"],
        },
        {
          id: "status_same",
          name: "Same work",
          nameKey: "same work",
          color: "label-orange",
          category: "canceled",
          position: 1,
          roles: ["duplicate"],
        },
        {
          id: "status_archived_done",
          name: "Archived done",
          nameKey: "archived done",
          color: "label-violet",
          category: "completed",
          position: 1,
          roles: [],
        },
      ] as const;
      for (const status of customStatuses) {
        h.store.run(
          `INSERT INTO task_statuses (
             id, name, name_key, description, color, category, position,
             merged_into_id, deleted_at, created_by, updated_by, created_at, updated_at
           ) VALUES (?, ?, ?, '', ?, ?, ?, NULL, NULL, '', '', 0, 0)`,
          status.id,
          status.name,
          status.nameKey,
          status.color,
          status.category,
          status.position,
        );
        for (const role of status.roles) {
          h.store.run("UPDATE task_status_roles SET status_id = ? WHERE role = ?", status.id, role);
        }
      }

      const created = createTaskResultSchema.parse(
        (
          await h.kernel.executeMutation({
            accountId: "owner-1",
            mutationId: "m-new",
            type: CREATE_TASK_MUTATION,
            payload: { id: "task-new", title: "New work" },
          })
        ).result,
      );
      expect(created.task.statusId).toBe("status_todo");

      const pull = await h.kernel.pull({ accountId: "owner-1", sinceSeq: 0 });
      if (pull.mode !== "snapshot") throw new Error("Expected snapshot");
      const statuses = (
        pull.collections.find((collection) => collection.collection === TASK_STATUSES_COLLECTION)
          ?.items ?? []
      ).map((raw) => taskStatusRowSchema.parse(raw));
      expect(findTaskStatusByRole(statuses, "canceled")?.id).toBe("status_wontfix");
      expect(findTaskStatusByRole(statuses, "duplicate")?.id).toBe("status_same");
      expect(findTaskStatusByRole(statuses, "accepted")?.id).toBe("status_shipped");
      expect(findTaskStatusByRole(statuses, "new_task")?.id).toBe("status_todo");
      expect(findTaskStatusByRole(statuses, "work_started")?.id).toBe("status_doing");

      // A manual move into any Completed status records the acceptance note, not just Done.
      await h.kernel.executeMutation({
        accountId: "owner-1",
        mutationId: "m-done",
        type: UPDATE_TASK_MUTATION,
        payload: { id: "task-new", statusId: "status_shipped" },
      });
      const events = listTaskEventsResultSchema.parse(
        await h.kernel.query({
          accountId: "owner-1",
          type: LIST_TASK_EVENTS_QUERY,
          payload: { taskId: "task-new" },
        }),
      ).events;
      expect(events.at(-1)).toMatchObject({
        kind: "status_changed",
        fromValue: "status_todo",
        toValue: "status_shipped",
        note: MARKED_ACCEPTED_WITHOUT_REVIEW_NOTE,
      });

      await h.kernel.executeMutation({
        accountId: "owner-1",
        mutationId: "m-archived-done",
        type: UPDATE_TASK_MUTATION,
        payload: { id: "task-new", statusId: "status_archived_done" },
      });
      const archivedEvents = listTaskEventsResultSchema.parse(
        await h.kernel.query({
          accountId: "owner-1",
          type: LIST_TASK_EVENTS_QUERY,
          payload: { taskId: "task-new" },
        }),
      ).events;
      expect(archivedEvents.at(-1)).toMatchObject({
        kind: "status_changed",
        toValue: "status_archived_done",
        note: MARKED_ACCEPTED_WITHOUT_REVIEW_NOTE,
      });
    } finally {
      h.store.close();
    }
  });
});
