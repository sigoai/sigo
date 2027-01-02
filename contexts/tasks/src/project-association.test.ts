import {
  openNodeSqliteStore,
  runNamespaceMigrations,
  type SqliteExecutor,
} from "@sigo/sqlite-store";
import {
  CREATE_PROJECT_MUTATION,
  DELETE_PROJECT_MUTATION,
  RESTORE_PROJECT_MUTATION,
  PROJECTS_COLLECTION,
  PROJECT_EVENTS_COLLECTION,
  UPDATE_PROJECT_MUTATION,
} from "@sigo/workspaces/contract";
import { WorkspaceStoreKernel, createProjectsWorkspaceModule } from "@sigo/workspaces/server";
import { expect, it } from "vitest";

import {
  CREATE_TASK_MUTATION,
  DELETE_TASK_MUTATION,
  LIST_TASK_EVENTS_QUERY,
  MOVE_TASK_MUTATION,
  RESTORE_TASK_MUTATION,
  TASKS_COLLECTION,
  TASK_COMPLETIONS_COLLECTION,
  TASK_RESTORE_WINDOW_MS,
  UPDATE_TASK_MUTATION,
  createTaskResultSchema,
  moveTaskResultSchema,
} from "./contract.ts";
import { createTasksWorkspaceModule } from "./server.ts";

const projectId = "660a1cdc-c11b-4c1f-98ac-ba8c680e45f9";
const accountId = "owner";

async function createHarness() {
  const store = openNodeSqliteStore(":memory:");
  let now = 100;
  const kernel = new WorkspaceStoreKernel({
    verifyOutgoing: true,
    store,
    now: () => now,
    modules: [createTasksWorkspaceModule(), createProjectsWorkspaceModule()],
  });
  await kernel.applyRosterSnapshot({
    workspaceId: "workspace",
    workspaceKey: "PAY",
    rosterVersion: 1,
    deletedAt: null,
    members: [{ accountId, role: "owner", name: "Ada" }],
  });

  let sequence = 0;
  return {
    store,
    kernel,
    advance: (ms = 100) => (now += ms),
    mutate: (type: string, payload: Record<string, unknown>) =>
      kernel.executeMutation({ accountId, mutationId: String(++sequence), type, payload }),
  };
}

function seedProjectHistory(store: SqliteExecutor, version: number, deletedId: string) {
  // Seed the old schema directly. Current Project mutations write event details.
  const status = version === 6 ? "backlog" : "planned";
  const project = {
    id: projectId,
    name: "backlog",
    shortId: "660a1cdcc11b",
    summary: "",
    icon: null,
    color: "tile-1",
    leadAccountId: accountId,
    targetDate: null,
    repositories: [],
    createdBy: accountId,
    createdAt: 100,
    updatedAt: 100,
    startedAt: null,
    closedAt: null,
    deletedAt: null,
    deletedBy: null,
    deletedByName: null,
  };
  const archive = { ...project, id: deletedId, shortId: "660a1cdcc11c", name: "Archive" };
  const deleted = { ...archive, deletedAt: 100, deletedBy: accountId, deletedByName: "Ada" };
  const tasks = [
    { id: "live", projectId },
    { id: "deleted", projectId: deletedId },
  ];
  store.exec(`
    INSERT INTO ws_meta VALUES ('workspace_id','workspace'), ('workspace_key','PAY'),
      ('roster_version','1'), ('seq','6');
    INSERT INTO ws_roster(account_id,role,display_name,updated_at) VALUES ('owner','owner','Ada',100);
    INSERT INTO tasks(id,number,title,project_id,created_by,created_at,updated_at,manual_order_key)
      VALUES ('live',1,'backlog','${projectId}','owner',100,100,'a0'),
             ('deleted',2,'backlog','${deletedId}','owner',100,100,'a1');
  `);
  for (const row of [project, deleted]) {
    store.run(
      `INSERT INTO projects(id,short_id,name,summary,status,lead_account_id,repositories,created_by,
        created_at,updated_at,deleted_at,deleted_by,deleted_by_name)
       VALUES (?,?,?,'',?,'owner','[]','owner',100,100,?,?,?)`,
      row.id,
      row.shortId,
      row.name,
      status,
      row.deletedAt,
      row.deletedBy,
      row.deletedByName,
    );
  }
  const event = {
    actorAccountId: accountId,
    actorName: "Ada",
    fromValue: null,
    createdAt: 100,
  };
  const liveStatus = {
    ...event,
    id: crypto.randomUUID(),
    projectId,
    kind: "status",
    toValue: status,
    ordinal: 1,
  };
  const archiveStatus = {
    ...liveStatus,
    id: crypto.randomUUID(),
    projectId: deletedId,
    ordinal: 2,
  };
  const removed = {
    ...archiveStatus,
    id: crypto.randomUUID(),
    kind: "deleted",
    toValue: null,
    ordinal: 3,
  };
  for (const row of [liveStatus, archiveStatus, removed]) {
    store.run(
      `INSERT INTO project_events(id,project_id,kind,actor_account_id,actor_name,from_value,to_value,created_at,ordinal)
       VALUES (?,?,?,'owner','Ada',NULL,?,100,?)`,
      row.id,
      row.projectId,
      row.kind,
      row.toValue,
      row.ordinal,
    );
  }
  const change = (seq: number, payload: { id: string } & Record<string, unknown>) => ({
    seq,
    collection: "kind" in payload ? PROJECT_EVENTS_COLLECTION : PROJECTS_COLLECTION,
    op: "upsert",
    entityId: payload.id,
    payload,
    actorAccountId: accountId,
    createdAt: 100,
  });
  const deleteEvent = change(6, removed);
  const changes = [
    change(1, { ...project, status }),
    change(2, liveStatus),
    change(3, { ...archive, status }),
    change(4, archiveStatus),
    change(5, { ...deleted, status }),
    deleteEvent,
  ];
  for (const change of changes) {
    store.run(
      `INSERT INTO ws_changes(seq,collection,op,entity_id,payload,actor_account_id,created_at)
       VALUES (?,?,?,?,?,?,?)`,
      change.seq,
      change.collection,
      change.op,
      change.entityId,
      JSON.stringify(change.payload),
      change.actorAccountId,
      change.createdAt,
    );
  }
  store.run(
    `INSERT INTO ws_mutations(mutation_id,mutation_type,actor_account_id,seq,result_json,created_at,changes_json)
     VALUES ('create','projects.create','owner',2,?,100,'[]'),
            ('delete','projects.delete','owner',6,?,100,'{"fromSeq":5}')`,
    JSON.stringify({ project: { ...project, status } }),
    JSON.stringify({ project: { ...deleted, status } }),
  );
  const original = { seq: 2, result: { project: { ...project, status: "planned" } } };
  const plannedArchive = { ...deleted, status: "planned" };
  const deletion = {
    seq: deleteEvent.seq,
    result: { project: plannedArchive },
    changes: [change(5, plannedArchive), deleteEvent],
  };
  return { tasks, original, deletion };
}

it.each([6, 7])(
  "refreshes Projects, Activity and receipts from migration %i without losing Tasks",
  async (version) => {
    const store = openNodeSqliteStore(":memory:");
    const deletedId = "660a1cdc-c11c-4c1f-98ac-ba8c680e45fa";
    const create = {
      accountId,
      mutationId: "create",
      type: CREATE_PROJECT_MUTATION,
      payload: { id: projectId, name: "backlog" },
    };
    try {
      const after = new WorkspaceStoreKernel({
        verifyOutgoing: true,
        store,
        now: () => 100,
        modules: [createTasksWorkspaceModule(), createProjectsWorkspaceModule()],
      });
      runNamespaceMigrations(
        store,
        after.migrationSets.map((set) =>
          set.namespace === "projects"
            ? { ...set, migrations: set.migrations.filter((m) => m.version <= version) }
            : set,
        ),
      );
      const { tasks, original, deletion } = store.transaction((tx) =>
        seedProjectHistory(tx, version, deletedId),
      );
      const snapshot = await after.pull({ accountId, sinceSeq: 0 });
      expect(snapshot).toMatchObject({
        mode: "snapshot",
        collections: expect.arrayContaining([
          {
            collection: PROJECTS_COLLECTION,
            items: [
              expect.objectContaining({
                id: projectId,
                name: "backlog",
                status: "planned",
                deletedAt: null,
              }),
              expect.objectContaining({ id: deletedId, status: "planned", deletedAt: 100 }),
            ],
          },
          {
            collection: TASKS_COLLECTION,
            items: expect.arrayContaining(
              tasks.map((task) =>
                expect.objectContaining({ ...task, title: "backlog", outcomeId: null }),
              ),
            ),
          },
        ]),
      });
      if (snapshot.mode !== "snapshot") throw new Error("Expected a snapshot.");
      expect(
        snapshot.collections.find(({ collection }) => collection === TASKS_COLLECTION)?.items,
      ).toHaveLength(2);
      const latest = await after.pull({ accountId, sinceSeq: deletion.seq });
      expect(latest.seq).toBeGreaterThan(deletion.seq);
      expect(latest).toMatchObject({
        mode: "delta",
        changes: expect.arrayContaining([
          expect.objectContaining({
            collection: PROJECTS_COLLECTION,
            payload: expect.objectContaining({ id: projectId, status: "planned" }),
          }),
          expect.objectContaining({
            collection: PROJECTS_COLLECTION,
            payload: expect.objectContaining({ id: deletedId, status: "planned", deletedAt: 100 }),
          }),
          expect.objectContaining({
            collection: PROJECT_EVENTS_COLLECTION,
            payload: expect.objectContaining({ projectId, kind: "status", toValue: "planned" }),
          }),
          expect.objectContaining({
            collection: PROJECT_EVENTS_COLLECTION,
            payload: expect.objectContaining({
              projectId: deletedId,
              kind: "status",
              toValue: "planned",
            }),
          }),
        ]),
      });
      expect(await after.pull({ accountId, sinceSeq: latest.seq })).toMatchObject({
        mode: "delta",
        changes: [],
        seq: latest.seq,
      });
      const delta = await after.pull({ accountId, sinceSeq: original.seq });
      expect(delta).toMatchObject({
        mode: "delta",
        changes: expect.arrayContaining([
          expect.objectContaining({
            collection: PROJECTS_COLLECTION,
            payload: expect.objectContaining({ id: deletedId, status: "planned" }),
          }),
          expect.objectContaining({
            collection: PROJECT_EVENTS_COLLECTION,
            payload: expect.objectContaining({ kind: "status", toValue: "planned" }),
          }),
        ]),
      });
      expect(await after.executeMutation(create)).toMatchObject({
        deduplicated: true,
        seq: original.seq,
        result: original.result,
        changes: [],
      });
      expect(
        await after.executeMutation({
          accountId,
          mutationId: "delete",
          type: DELETE_PROJECT_MUTATION,
          payload: { id: deletedId },
        }),
      ).toMatchObject({
        deduplicated: true,
        seq: deletion.seq,
        result: deletion.result,
        changes: deletion.changes,
      });
    } finally {
      store.close();
    }
  },
);

it.each(["planned", "paused"] as const)(
  "handles the first started Task in a %s Project in the Task transaction",
  async (status) => {
    const h = await createHarness();
    try {
      await h.mutate(CREATE_PROJECT_MUTATION, { id: projectId, name: "Payments", status });
      await h.mutate(CREATE_TASK_MUTATION, { id: "root", title: "Settle cards", projectId });
      const now = h.advance();
      const started = await h.mutate(UPDATE_TASK_MUTATION, {
        id: "root",
        statusId: "status_in_progress",
      });
      expect(started.changes).toContainEqual(
        expect.objectContaining({
          collection: TASKS_COLLECTION,
          payload: expect.objectContaining({ id: "root", statusId: "status_in_progress" }),
        }),
      );
      const projectChanges = started.changes.filter(
        ({ collection }) => collection !== TASKS_COLLECTION,
      );
      const expected =
        status === "paused"
          ? []
          : [
              {
                collection: PROJECTS_COLLECTION,
                payload: { id: projectId, status: "in_progress", startedAt: now, closedAt: null },
              },
              {
                collection: PROJECT_EVENTS_COLLECTION,
                payload: {
                  projectId,
                  kind: "status",
                  actorAccountId: null,
                  actorName: null,
                  fromValue: status,
                  toValue: "in_progress",
                },
              },
            ];
      expect(projectChanges).toMatchObject(expected);

      const completed = await h.mutate(UPDATE_TASK_MUTATION, {
        id: "root",
        statusId: "status_accepted",
      });
      expect(completed.changes.map(({ collection }) => collection)).toEqual([
        TASK_COMPLETIONS_COLLECTION,
        TASKS_COLLECTION,
      ]);

      const closedAt = h.advance();
      const canceled = await h.mutate(UPDATE_PROJECT_MUTATION, {
        id: projectId,
        status: "canceled",
      });
      expect(canceled.result).toMatchObject({ project: { status: "canceled", closedAt } });
      h.advance();
      const reopened = await h.mutate(UPDATE_PROJECT_MUTATION, {
        id: projectId,
        status: "planned",
      });
      expect(reopened.result).toMatchObject({
        project: { closedAt: null, startedAt: status === "paused" ? null : now },
      });
    } finally {
      h.store.close();
    }
  },
);

it("projects root membership through nested Tasks in mutation and snapshot results", async () => {
  const h = await createHarness();
  try {
    await h.mutate(CREATE_PROJECT_MUTATION, { id: projectId, name: "Payments" });
    await h.mutate(CREATE_TASK_MUTATION, { id: "root", title: "Settle cards" });
    await h.mutate(CREATE_TASK_MUTATION, {
      id: "child",
      title: "Check fees",
      parentTaskId: "root",
    });
    await h.mutate(CREATE_TASK_MUTATION, {
      id: "grandchild",
      title: "Check exchange rate",
      parentTaskId: "child",
    });

    await expect(h.mutate(UPDATE_TASK_MUTATION, { id: "child", projectId })).rejects.toThrow(
      "A sub-task follows its parent's Project.",
    );
    await expect(
      h.mutate(MOVE_TASK_MUTATION, { ids: ["root"], parentTaskId: "grandchild" }),
    ).rejects.toThrow("Task parent would create a cycle.");
    await expect(
      h.mutate(UPDATE_TASK_MUTATION, { id: "root", projectId: "missing" }),
    ).rejects.toThrow("Choose an active Project in this Workspace.");

    const assigned = await h.mutate(UPDATE_TASK_MUTATION, { id: "root", projectId });
    expect(assigned.changes).toHaveLength(3);
    for (const id of ["root", "child", "grandchild"]) {
      expect(assigned.changes).toContainEqual(
        expect.objectContaining({
          collection: TASKS_COLLECTION,
          payload: expect.objectContaining({ id, projectId }),
        }),
      );
    }
    expect(await h.kernel.pull({ accountId, sinceSeq: 0 })).toMatchObject({
      mode: "snapshot",
      collections: expect.arrayContaining([
        {
          collection: TASKS_COLLECTION,
          items: expect.arrayContaining([
            expect.objectContaining({ id: "child", projectId }),
            expect.objectContaining({ id: "grandchild", projectId }),
          ]),
        },
      ]),
    });
    const started = await h.mutate(UPDATE_TASK_MUTATION, {
      id: "grandchild",
      statusId: "status_in_progress",
    });
    expect(started.changes).toContainEqual(
      expect.objectContaining({
        collection: PROJECTS_COLLECTION,
        payload: expect.objectContaining({ id: projectId, status: "in_progress" }),
      }),
    );
  } finally {
    h.store.close();
  }
});

it("keeps Project membership when an offline sub-task is created after the parent Task is purged", async () => {
  const h = await createHarness();
  try {
    await h.mutate(CREATE_PROJECT_MUTATION, { id: projectId, name: "Payments" });
    await h.mutate(CREATE_TASK_MUTATION, { id: "root", title: "Settle cards", projectId });
    const started = await h.mutate(CREATE_TASK_MUTATION, {
      id: "child",
      title: "Check fees",
      parentTaskId: "root",
      statusId: "status_in_review",
    });
    expect(started.result).toMatchObject({ task: { id: "child", projectId } });
    expect(started.changes).toContainEqual(
      expect.objectContaining({
        collection: PROJECTS_COLLECTION,
        payload: expect.objectContaining({ id: projectId, status: "in_progress" }),
      }),
    );

    await h.mutate(DELETE_TASK_MUTATION, { id: "root", subtree: true });
    h.advance(TASK_RESTORE_WINDOW_MS);
    await h.kernel.onAlarm();

    const recovered = await h.mutate(CREATE_TASK_MUTATION, {
      id: "offline",
      title: "Recover child's follow-up",
      parentTaskId: "child",
      parentRecovery: { projectId },
    });
    expect(recovered.result).toMatchObject({
      task: { id: "offline", parentTaskId: null, subTaskOrderKey: null, projectId },
      recovery: { parentIdentifier: "PAY-2", projectId, projectPurged: false, parentPurged: true },
    });
  } finally {
    h.store.close();
  }
});

it.each(["project-first", "parent-first"] as const)(
  "recovers offline sub-tasks after the Project and former parent are purged in %s order",
  async (order) => {
    const h = await createHarness();
    try {
      await h.mutate(CREATE_PROJECT_MUTATION, { id: projectId, name: "Payments" });
      await h.mutate(CREATE_TASK_MUTATION, { id: "root", title: "Settle cards", projectId });
      const removeParent = () => h.mutate(DELETE_TASK_MUTATION, { id: "root", subtree: true });
      const removeProject = () => h.mutate(DELETE_PROJECT_MUTATION, { id: projectId });
      await (order === "project-first" ? removeProject() : removeParent());
      h.advance();
      await (order === "project-first" ? removeParent() : removeProject());

      const cached = { title: "Recover fees", parentTaskId: "root", parentRecovery: { projectId } };
      await expect(
        h.mutate(CREATE_TASK_MUTATION, { ...cached, id: "before-purge" }),
      ).resolves.toMatchObject({
        result: {
          task: { parentTaskId: null, projectId },
          recovery: {
            projectId,
            projectName: "Payments",
            projectPurged: false,
            parentPurged: false,
          },
        },
      });
      h.advance(TASK_RESTORE_WINDOW_MS - 100);
      await h.kernel.onAlarm();
      const projectPurgedFirst = order === "project-first";
      await expect(
        h.mutate(CREATE_TASK_MUTATION, { ...cached, id: "after-first-purge" }),
      ).resolves.toMatchObject({
        result: {
          task: { parentTaskId: null, projectId: projectPurgedFirst ? null : projectId },
          recovery: { projectPurged: projectPurgedFirst, parentPurged: !projectPurgedFirst },
        },
      });

      h.advance();
      await h.kernel.onAlarm();

      await expect(
        h.mutate(CREATE_TASK_MUTATION, { ...cached, id: "after-purge" }),
      ).resolves.toMatchObject({
        result: {
          task: { parentTaskId: null, projectId: null },
          recovery: { projectPurged: true, parentPurged: true },
        },
      });
      await expect(
        h.mutate(CREATE_TASK_MUTATION, {
          ...cached,
          id: "unrelated",
          parentTaskId: "missing",
        }),
      ).rejects.toMatchObject({ code: "INVALID_MUTATION" });
    } finally {
      h.store.close();
    }
  },
);

it.each(["deleted", "purged"] as const)(
  "restores an independent subtree with a deleted former parent and a %s Project",
  async (projectState) => {
    const h = await createHarness();
    try {
      await h.mutate(CREATE_PROJECT_MUTATION, { id: projectId, name: "Payments" });
      await h.mutate(CREATE_TASK_MUTATION, { id: "root", title: "Settle cards", projectId });
      await h.mutate(CREATE_TASK_MUTATION, {
        id: "child",
        title: "Check fees",
        parentTaskId: "root",
      });
      await h.mutate(CREATE_TASK_MUTATION, {
        id: "nested",
        title: "Check refunded fees",
        parentTaskId: "child",
      });
      await h.mutate(DELETE_PROJECT_MUTATION, { id: projectId });
      h.advance();
      await h.mutate(DELETE_TASK_MUTATION, { id: "child", subtree: true });
      await h.mutate(DELETE_TASK_MUTATION, { id: "root", subtree: true });
      const projectPurged = projectState === "purged";
      if (projectPurged) {
        h.advance(TASK_RESTORE_WINDOW_MS - 100);
        await h.kernel.onAlarm();
      }
      const restoredProjectId = projectPurged ? null : projectId;

      await expect(h.mutate(RESTORE_TASK_MUTATION, { id: "child" })).resolves.toMatchObject({
        result: {
          task: {
            id: "child",
            parentTaskId: null,
            subTaskOrderKey: null,
            projectId: restoredProjectId,
          },
          recovery: { parentIdentifier: "PAY-1", projectId: restoredProjectId, projectPurged },
        },
        changes: expect.arrayContaining([
          expect.objectContaining({
            entityId: "nested",
            payload: expect.objectContaining({
              parentTaskId: "child",
              projectId: restoredProjectId,
            }),
          }),
        ]),
      });
    } finally {
      h.store.close();
    }
  },
);

it("keeps Task links while a Project is deleted and clears them on purge", async () => {
  const h = await createHarness();
  try {
    await h.mutate(CREATE_PROJECT_MUTATION, { id: projectId, name: "Payments" });
    await h.mutate(CREATE_TASK_MUTATION, { id: "root", title: "Settle cards", projectId });
    await h.mutate(CREATE_TASK_MUTATION, {
      id: "child",
      title: "Check fees",
      parentTaskId: "root",
    });

    const deleted = await h.mutate(DELETE_PROJECT_MUTATION, { id: projectId });
    expect(deleted.changes.map(({ collection }) => collection)).toEqual([
      PROJECTS_COLLECTION,
      PROJECT_EVENTS_COLLECTION,
    ]);
    await expect(
      h.mutate(CREATE_TASK_MUTATION, { id: "new-task", title: "New Task", projectId }),
    ).rejects.toThrow("Choose an active Project in this Workspace.");
    await expect(
      h.mutate(UPDATE_TASK_MUTATION, { id: "root", title: "Settle all cards" }),
    ).resolves.toMatchObject({ result: { task: { projectId } } });
    await h.mutate(RESTORE_PROJECT_MUTATION, { id: projectId });
    expect(await h.kernel.pull({ accountId, sinceSeq: 0 })).toMatchObject({
      mode: "snapshot",
      collections: expect.arrayContaining([
        {
          collection: TASKS_COLLECTION,
          items: expect.arrayContaining([
            expect.objectContaining({ id: "root", projectId }),
            expect.objectContaining({ id: "child", projectId }),
          ]),
        },
      ]),
    });

    const deletedAgain = await h.mutate(DELETE_PROJECT_MUTATION, { id: projectId });
    h.advance(TASK_RESTORE_WINDOW_MS);
    await h.kernel.onAlarm();
    expect(await h.kernel.pull({ accountId, sinceSeq: deletedAgain.seq })).toMatchObject({
      mode: "delta",
      changes: expect.arrayContaining([
        expect.objectContaining({
          collection: TASKS_COLLECTION,
          payload: expect.objectContaining({ id: "root", projectId: null }),
        }),
        expect.objectContaining({
          collection: TASKS_COLLECTION,
          payload: expect.objectContaining({ id: "child", projectId: null }),
        }),
        expect.objectContaining({
          collection: PROJECTS_COLLECTION,
          entityId: projectId,
          op: "delete",
        }),
      ]),
    });
  } finally {
    h.store.close();
  }
});

it("applies ordered Task moves atomically and undoes only the move it owns", async () => {
  const h = await createHarness();
  try {
    await h.mutate(CREATE_PROJECT_MUTATION, { id: projectId, name: "Payments" });
    await h.mutate(CREATE_TASK_MUTATION, { id: "root", title: "Root", projectId });
    await h.mutate(CREATE_TASK_MUTATION, { id: "first", title: "First", parentTaskId: "root" });
    await h.mutate(CREATE_TASK_MUTATION, { id: "second", title: "Second", parentTaskId: "root" });
    const moved = await h.mutate(MOVE_TASK_MUTATION, {
      ids: ["second"],
      parentTaskId: "root",
      beforeTaskId: "first",
    });
    const { operationId } = moveTaskResultSchema.parse(moved.result);
    const snapshot = await h.kernel.pull({ accountId, sinceSeq: 0 });
    expect(snapshot.mode).toBe("snapshot");
    if (snapshot.mode !== "snapshot") throw new Error("Expected Task snapshot");
    const rows = snapshot.collections.find(
      ({ collection }) => collection === TASKS_COLLECTION,
    )?.items;
    const firstKey = rows?.find(({ id }) => id === "first")?.subTaskOrderKey;
    const secondKey = rows?.find(({ id }) => id === "second")?.subTaskOrderKey;
    expect(
      typeof firstKey === "string" && typeof secondKey === "string" && secondKey < firstKey,
    ).toBe(true);

    await expect(
      h.mutate(MOVE_TASK_MUTATION, { ids: ["first", "missing"], parentTaskId: null }),
    ).rejects.toThrow("Task not found.");
    await h.mutate(UPDATE_TASK_MUTATION, { id: "second", title: "Renamed" });
    const undo = {
      accountId,
      mutationId: "undo-retry",
      type: MOVE_TASK_MUTATION,
      payload: { undoOperationId: operationId },
    };
    const applied = await h.kernel.executeMutation(undo);
    expect(applied).toMatchObject({
      result: { tasks: [{ id: "second", title: "Renamed", parentTaskId: "root" }] },
    });
    await expect(h.kernel.executeMutation(undo)).resolves.toEqual({
      ...applied,
      deduplicated: true,
    });
    await expect(h.mutate(MOVE_TASK_MUTATION, { undoOperationId: operationId })).rejects.toThrow(
      "already",
    );
  } finally {
    h.store.close();
  }
});

it("rejects deep cycles and a stale batch undo without changing any Task", async () => {
  const h = await createHarness();
  try {
    for (let i = 0; i < 14; i += 1) {
      await h.mutate(CREATE_TASK_MUTATION, {
        id: String(i),
        title: `Task ${i}`,
        ...(i > 0 && { parentTaskId: String(i - 1) }),
      });
    }
    await expect(h.mutate(MOVE_TASK_MUTATION, { ids: ["0"], parentTaskId: "13" })).rejects.toThrow(
      "Task parent would create a cycle.",
    );
    await expect(
      h.mutate(UPDATE_TASK_MUTATION, { id: "0", title: "Invalid", parentTaskId: "13" }),
    ).rejects.toThrow("Task parent would create a cycle.");
    const batch = await h.mutate(MOVE_TASK_MUTATION, { ids: ["12", "13"], parentTaskId: "0" });
    const { operationId } = moveTaskResultSchema.parse(batch.result);
    await h.mutate(MOVE_TASK_MUTATION, { ids: ["13"], parentTaskId: null });
    await expect(h.mutate(MOVE_TASK_MUTATION, { undoOperationId: operationId })).rejects.toThrow(
      "changed position",
    );
    const snapshot = await h.kernel.pull({ accountId, sinceSeq: 0 });
    expect(snapshot).toMatchObject({
      mode: "snapshot",
      collections: expect.arrayContaining([
        expect.objectContaining({
          collection: TASKS_COLLECTION,
          items: expect.arrayContaining([
            expect.objectContaining({ id: "0", title: "Task 0", parentTaskId: null }),
            expect.objectContaining({ id: "12", parentTaskId: "0" }),
            expect.objectContaining({ id: "13", parentTaskId: null, subTaskOrderKey: null }),
          ]),
        }),
      ]),
    });
  } finally {
    h.store.close();
  }
});

it("appends sub-tasks and snapshots parent details when a move keeps the former Project", async () => {
  const h = await createHarness();
  try {
    await h.mutate(CREATE_PROJECT_MUTATION, { id: projectId, name: "Payments" });
    await h.mutate(CREATE_TASK_MUTATION, { id: "root", title: "Settle cards", projectId });
    const first = await h.mutate(CREATE_TASK_MUTATION, {
      id: "first",
      title: "First",
      parentTaskId: "root",
    });
    const second = await h.mutate(CREATE_TASK_MUTATION, {
      id: "second",
      title: "Second",
      parentTaskId: "root",
    });
    const firstKey = createTaskResultSchema.parse(first.result).task.subTaskOrderKey;
    const secondKey = createTaskResultSchema.parse(second.result).task.subTaskOrderKey;
    expect(
      typeof firstKey === "string" && typeof secondKey === "string" && firstKey < secondKey,
    ).toBe(true);
    await h.mutate(UPDATE_TASK_MUTATION, { id: "root", title: "Retitled parent" });
    await expect(
      h.mutate(MOVE_TASK_MUTATION, { ids: ["first"], parentTaskId: null }),
    ).resolves.toMatchObject({
      result: { tasks: [{ id: "first", parentTaskId: null, subTaskOrderKey: null, projectId }] },
    });
    const result = await h.kernel.query({
      accountId,
      type: LIST_TASK_EVENTS_QUERY,
      payload: { taskId: "first" },
    });
    expect(result).toMatchObject({
      events: expect.arrayContaining(
        [
          {
            kind: "parent_task_changed",
            payload: {
              previousParent: null,
              nextParent: { number: 1, identifier: "PAY-1", title: "Settle cards" },
            },
          },
          {
            kind: "parent_task_changed",
            payload: {
              previousParent: { number: 1, identifier: "PAY-1", title: "Retitled parent" },
              nextParent: null,
            },
          },
        ].map((event) => expect.objectContaining(event)),
      ),
    });
  } finally {
    h.store.close();
  }
});
