import { openNodeSqliteStore } from "@sigo/sqlite-store";
import { WorkspaceStoreKernel } from "@sigo/workspaces/server";
import { afterEach, describe, expect, it } from "vitest";

import {
  CREATE_TASK_MUTATION,
  LIST_TASK_EVENTS_QUERY,
  CREATE_MANY_TASKS_MUTATION,
  createManyTasksResultSchema,
  DELETE_TASK_MUTATION,
  GET_DELETED_TASK_INFO_QUERY,
  RESTORE_TASK_MUTATION,
  TASK_RESTORE_WINDOW_MS,
} from "./contract.ts";
import { createTasksWorkspaceModule, readTaskDescriptionConversion } from "./server.ts";

const stores: ReturnType<typeof openNodeSqliteStore>[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
});

async function taskWorkspace() {
  const store = openNodeSqliteStore(":memory:");
  stores.push(store);
  let now = 1_700_000_000_000;
  let sequence = 0;
  const purged: string[] = [];
  const kernel = new WorkspaceStoreKernel({
    verifyOutgoing: true,
    store,
    modules: [
      createTasksWorkspaceModule(),
      {
        name: "purge-observer",
        hooks: { onEntityPurged: (_ctx, event) => void purged.push(event.entityId) },
      },
    ],
    now: () => now,
    alarmScheduler: {
      setAlarm: async () => {},
      deleteAlarm: async () => {},
      getAlarm: async () => null,
    },
  });
  await kernel.applyRosterSnapshot(
    {
      workspaceId: "ws",
      workspaceKey: "PAY",
      rosterVersion: 1,
      deletedAt: null,
      members: [
        { accountId: "owner", name: "Ada", role: "owner" },
        { accountId: "member", name: "Mei", role: "member" },
        { accountId: "guest", name: "Bob", role: "guest" },
      ],
    },
    { init: true },
  );
  function mutate(
    type: string,
    payload: unknown,
    accountId = "owner",
    mutationId = String(++sequence),
  ) {
    return kernel.executeMutation({
      type,
      payload,
      accountId,
      mutationId,
    });
  }
  return {
    mutate,
    kernel,
    events: (taskId: string) =>
      kernel.query({ accountId: "owner", type: LIST_TASK_EVENTS_QUERY, payload: { taskId } }),
    create: (id: string, parentTaskId?: string) =>
      mutate(CREATE_TASK_MUTATION, { id, title: id, parentTaskId }),
    info: (taskId: string, accountId = "owner") =>
      kernel.query({ accountId, type: GET_DELETED_TASK_INFO_QUERY, payload: { taskId } }),
    readConversion: (taskId: string, operationId: string) =>
      readTaskDescriptionConversion(store, taskId, operationId),
    advance: (ms: number) => {
      now += ms;
    },
    purge: async (elapsed = TASK_RESTORE_WINDOW_MS) => {
      now += elapsed;
      await kernel.onAlarm();
    },
    purged,
  };
}

describe("subtree deletion", () => {
  it("requires explicit subtree support and restores exactly the Tasks deleted together", async () => {
    const h = await taskWorkspace();
    await h.create("root");
    const child = await h.create("child", "root");
    await h.create("nested", "child");
    await h.create("separate", "root");
    await h.mutate(DELETE_TASK_MUTATION, { id: "separate" }, "member");

    await expect(h.mutate(DELETE_TASK_MUTATION, { id: "root" })).rejects.toMatchObject({
      data: { reason: "task_subtree_delete_required" },
    });
    await expect(h.info("child")).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(
      h.mutate(DELETE_TASK_MUTATION, { id: "root", subtree: true }, "guest"),
    ).rejects.toMatchObject({ code: "GUEST_READ_ONLY" });
    await expect(
      h.mutate(DELETE_TASK_MUTATION, { id: "root", subtree: true }),
    ).resolves.toMatchObject({ result: { deletedTaskIds: ["root", "child", "nested"] } });

    await expect(h.info("nested")).resolves.toMatchObject({
      deletedInfo: {
        canRestore: true,
        deletionRoot: { taskId: "root", identifier: "PAY-1", subTaskCount: 2 },
      },
    });
    await expect(h.info("nested", "member")).resolves.toMatchObject({
      deletedInfo: { canRestore: false },
    });
    await expect(h.mutate(RESTORE_TASK_MUTATION, { id: "nested" })).rejects.toMatchObject({
      data: { reason: "restore_deletion_root" },
    });
    await expect(h.mutate(RESTORE_TASK_MUTATION, { id: "root" })).resolves.toMatchObject({
      changes: expect.arrayContaining(
        child.changes
          .filter(({ collection }) => collection === "tasks")
          .map((change) =>
            expect.objectContaining({
              entityId: change.entityId,
              payload: expect.objectContaining({ parentTaskId: "root" }),
            }),
          ),
      ),
    });
    await expect(h.info("separate")).resolves.toMatchObject({
      deletedInfo: { taskId: "separate", deletedBy: "member" },
    });
  });

  it("purges every Task and description in a batch and keeps the unrelated live Tasks", async () => {
    const h = await taskWorkspace();
    await h.create("root");
    await h.create("child", "root");
    await h.create("nested", "child");
    await h.create("live");
    await h.mutate(DELETE_TASK_MUTATION, { id: "root", subtree: true });

    await h.purge();
    expect(h.purged.toSorted()).toEqual(["child", "nested", "root"]);
    await expect(h.info("nested")).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(h.create("new-child", "live")).resolves.toMatchObject({
      result: { task: { parentTaskId: "live" } },
    });
  });

  it("rejects an Undo when the root was since restored and deleted again", async () => {
    const h = await taskWorkspace();
    await h.create("root");
    const first = await h.mutate(DELETE_TASK_MUTATION, { id: "root", subtree: true });
    await h.mutate(RESTORE_TASK_MUTATION, { id: "root" });
    await h.mutate(DELETE_TASK_MUTATION, { id: "root", subtree: true });

    await expect(
      h.mutate(RESTORE_TASK_MUTATION, {
        id: "root",
        expectedDeleteMutationId: first.mutationId,
      }),
    ).rejects.toMatchObject({ data: { reason: "task_delete_undo_conflict" } });
    await expect(h.info("root")).resolves.toMatchObject({
      deletedInfo: { taskId: "root" },
    });
  });
});

describe("batch creation", () => {
  it("creates a nested batch only once, records one parent event, and undoes the same batch once", async () => {
    const h = await taskWorkspace();
    await h.create("root");
    await h.create("existing", "root");
    const tasks = [
      { id: "a", title: "First", parentTaskId: "root" },
      { id: "b", title: "Nested", parentTaskId: "a" },
      { id: "c", title: "Second", parentTaskId: "root" },
    ];
    const batch = await h.mutate(CREATE_MANY_TASKS_MUTATION, { tasks }, "owner", "create-batch");
    expect(batch.result).toMatchObject({
      operationId: "create-batch",
      tasks: tasks.map(({ id, parentTaskId }) => ({ task: { id, parentTaskId } })),
    });
    expect(
      await h.mutate(CREATE_MANY_TASKS_MUTATION, { tasks }, "owner", "create-batch"),
    ).toMatchObject({
      deduplicated: true,
      result: batch.result,
    });
    expect(await h.events("root")).toMatchObject({
      events: [
        { kind: "created" },
        {
          kind: "sub_tasks_added",
          payload: {
            subTasks: [
              { id: "a", depth: 0 },
              { id: "b", depth: 1 },
              { id: "c", depth: 0 },
            ],
          },
        },
      ],
    });
    const inverse = { undoOperationId: "create-batch" };
    await expect(h.mutate(CREATE_MANY_TASKS_MUTATION, inverse, "member")).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    const undo = await h.mutate(CREATE_MANY_TASKS_MUTATION, inverse, "owner", "undo-batch");
    expect(undo.result).toMatchObject({ deletedTaskIds: ["a", "b", "c"] });
    expect(
      await h.mutate(CREATE_MANY_TASKS_MUTATION, inverse, "owner", "undo-batch"),
    ).toMatchObject({
      deduplicated: true,
      result: undo.result,
    });
    await expect(h.info("existing")).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("records a live description edit before its Markdown snapshot can settle", async () => {
    const h = await taskWorkspace();
    await h.create("root");
    await h.mutate(
      CREATE_MANY_TASKS_MUTATION,
      {
        tasks: [{ id: "fresh", title: "New Task", parentTaskId: "root" }],
      },
      "owner",
      "create-batch",
    );

    expect(h.kernel.reserveEntityBodyWrite("guest", "task", "fresh", "description")).toBe(false);
    expect(h.kernel.reserveEntityBodyWrite("member", "task", "fresh", "description")).toBe(true);
    await expect(
      h.mutate(CREATE_MANY_TASKS_MUTATION, { undoOperationId: "create-batch" }),
    ).rejects.toThrow("Someone edited PAY-2");
    await expect(h.info("fresh")).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("deduplicates independent conversion IDs and rejects a partly overlapping selection", async () => {
    const h = await taskWorkspace();
    await h.create("root");
    const entry = {
      blockId: "row",
      itemId: "item",
      itemType: "listItem",
      itemChecked: false,
      from: 0,
      to: 3,
      expected: '[{"type":"text","text":"One"}]',
    };
    const source = { taskId: "root", entries: [entry] };
    const first = await h.mutate(
      CREATE_MANY_TASKS_MUTATION,
      {
        tasks: [{ id: "first", title: "One", parentTaskId: "root" }],
        conversion: source,
      },
      "owner",
      "conversion-owner",
    );
    const duplicate = await h.mutate(
      CREATE_MANY_TASKS_MUTATION,
      {
        tasks: [{ id: "duplicate", title: "One", parentTaskId: "root" }],
        conversion: source,
      },
      "member",
      "conversion-member",
    );
    expect(duplicate.result).toEqual(first.result);
    expect(duplicate.changes).toEqual([]);
    await expect(
      h.mutate(
        CREATE_MANY_TASKS_MUTATION,
        {
          tasks: [
            { id: "duplicate", title: "One", parentTaskId: "root" },
            { id: "extra", title: "Two", parentTaskId: "root" },
          ],
          conversion: {
            ...source,
            entries: [entry, { ...entry, blockId: "other", itemId: "another" }],
          },
        },
        "member",
      ),
    ).rejects.toThrow("overlaps this selection");
    await expect(
      h.mutate(CREATE_MANY_TASKS_MUTATION, { undoOperationId: "conversion-owner" }),
    ).rejects.toThrow("from the description");
  });

  it("redacts purged batch bodies and returns a terminal outcome for both retry IDs", async () => {
    const h = await taskWorkspace();
    await h.create("root");
    const create = (id: string) => ({
      tasks: [{ id, title: "Private original title", parentTaskId: "root" }],
      conversion: {
        taskId: "root",
        entries: [
          {
            blockId: "paragraph",
            itemId: "checked-item",
            itemType: "taskItem",
            itemChecked: true,
            from: 0,
            to: 8,
            expected: '[{"type":"text","text":"Original"}]',
          },
        ],
      },
    });
    await h.mutate(CREATE_MANY_TASKS_MUTATION, create("child"), "owner", "original");
    await h.mutate(DELETE_TASK_MUTATION, { id: "child" });
    expect(h.readConversion("root", "original")).toMatchObject({ tasksLive: false });
    h.advance(TASK_RESTORE_WINDOW_MS - 1);
    await h.mutate(CREATE_MANY_TASKS_MUTATION, create("alias-child"), "member", "alias");
    await h.purge(1);
    expect(h.readConversion("root", "original")).toBeNull();
    for (const retry of ["original", "alias", "late-alias"]) {
      await expect(
        h.mutate(
          CREATE_MANY_TASKS_MUTATION,
          create("retry-child"),
          retry === "original" ? "owner" : "member",
          retry,
        ),
      ).resolves.toMatchObject({
        result: { operationId: "original", tasks: [], purged: true },
        changes: [],
      });
    }
  });

  it("identifies overlapping range claims by Yjs items after selected offsets shift", async () => {
    const h = await taskWorkspace();
    await h.create("root");
    const reserve = (id: string, from: number, expected: string, start: number, end: number) =>
      h.mutate(CREATE_MANY_TASKS_MUTATION, {
        tasks: [{ id, title: expected, parentTaskId: "root" }],
        conversion: {
          taskId: "root",
          entries: [
            {
              blockId: "paragraph",
              from,
              to: from + expected.length,
              expected: JSON.stringify([{ type: "text", text: expected }]),
              startAnchor: "start-" + start,
              endAnchor: "end-" + end,
              spans: [{ client: 21, start, end }],
            },
          ],
        },
      });
    await reserve("first", 0, "A particularly long phrase", 101, 127);
    await expect(reserve("overlap", 30, "phrase", 121, 127)).rejects.toMatchObject({
      code: "CONFLICT",
    });
    await expect(reserve("second", 2, "A distinct phrase", 128, 145)).resolves.toMatchObject({
      result: { tasks: [{ task: { id: "second" } }] },
    });
  });

  it("accepts 100 rows and rejects empty, over-limit, and child-first batches", async () => {
    const h = await taskWorkspace();
    const tasks = Array.from({ length: 101 }, (_, row) => ({
      id: `task-${row}`,
      title: `Task ${row}`,
      ...(row > 0 && { parentTaskId: "task-0" }),
    }));
    for (const invalidBatch of [[], tasks, tasks.slice(0, 2).toReversed()]) {
      await expect(
        h.mutate(CREATE_MANY_TASKS_MUTATION, { tasks: invalidBatch }),
      ).rejects.toMatchObject({
        code: "INVALID_MUTATION",
      });
    }
    const result = await h.mutate(CREATE_MANY_TASKS_MUTATION, { tasks: tasks.slice(0, 100) });
    const created = createManyTasksResultSchema.parse(result.result);
    expect(created.tasks).toHaveLength(100);
    expect(created.tasks[0]?.task.number).toBe(1);
    expect(created.tasks[99]?.task.number).toBe(100);
  });

  it("rolls back earlier rows when a later row is invalid", async () => {
    const h = await taskWorkspace();
    await h.create("root");
    await expect(
      h.mutate(CREATE_MANY_TASKS_MUTATION, {
        tasks: [
          { id: "a", title: "First", parentTaskId: "root" },
          { id: "b", title: "Invalid status", parentTaskId: "a", statusId: "missing" },
        ],
      }),
    ).rejects.toThrow("Unknown Task status");
    await expect(h.create("a", "root")).resolves.toMatchObject({
      result: { task: { number: 2 } },
    });
  });

  it.each(["deleted", "purged"])(
    "recovers only the external edge when the parent was %s before replay",
    async (parentState) => {
      const h = await taskWorkspace();
      await h.create("root");
      const queued = {
        tasks: [
          { id: "a", title: "First", parentTaskId: "root", parentRecovery: { projectId: null } },
          { id: "b", title: "Nested", parentTaskId: "a" },
          { id: "c", title: "First grandchild", parentTaskId: "b" },
          { id: "d", title: "Second grandchild", parentTaskId: "b" },
        ],
      };
      await h.mutate(DELETE_TASK_MUTATION, { id: "root", subtree: true }, "member");
      if (parentState === "purged") await h.purge();
      const response = await h.mutate(CREATE_MANY_TASKS_MUTATION, queued, "owner", "offline-paste");
      const batch = createManyTasksResultSchema.parse(response.result);
      expect(batch.tasks).toMatchObject([
        {
          task: { id: "a", parentTaskId: null, subTaskOrderKey: null },
          recovery: { parentIdentifier: "PAY-1", parentPurged: parentState === "purged" },
        },
        { task: { id: "b", parentTaskId: "a" } },
        { task: { id: "c", parentTaskId: "b" } },
        { task: { id: "d", parentTaskId: "b" } },
      ]);
      expect(batch.tasks.filter((result) => result.recovery).map(({ task }) => task.id)).toEqual([
        "a",
      ]);
      const firstKey = batch.tasks[2]?.task.subTaskOrderKey;
      const secondKey = batch.tasks[3]?.task.subTaskOrderKey;
      expect(firstKey && secondKey && firstKey < secondKey).toBe(true);
      expect(
        await h.mutate(CREATE_MANY_TASKS_MUTATION, queued, "owner", "offline-paste"),
      ).toMatchObject({
        deduplicated: true,
        result: batch,
      });
    },
  );

  it.each([
    {
      type: "tasks.create",
      payload: { id: "new-child", title: "New child", parentTaskId: "a" },
      reason: "added a sub-task",
    },
    {
      type: "comments.post",
      payload: { id: "new-comment", subject: { kind: "task", id: "a" }, body: "Keep this" },
      reason: "added a comment",
    },
    { type: "tasks.update", payload: { id: "a", title: "New title" }, reason: "edited" },
    { type: "tasks.move", payload: { ids: ["a"], parentTaskId: null }, reason: "moved" },
  ])(
    "rejects the entire undo after a second member records $type",
    async ({ type, payload, reason }) => {
      const h = await taskWorkspace();
      await h.create("root");
      const { mutationId } = await h.mutate(CREATE_MANY_TASKS_MUTATION, {
        tasks: [
          { id: "a", title: "First", parentTaskId: "root" },
          { id: "b", title: "Second", parentTaskId: "root" },
        ],
      });
      await h.mutate(type, payload, "member");
      await expect(
        h.mutate(CREATE_MANY_TASKS_MUTATION, { undoOperationId: mutationId }),
      ).rejects.toThrow(reason);
      await expect(
        h.mutate("tasks.update", { id: "b", title: "Still here" }),
      ).resolves.toMatchObject({
        result: { task: { title: "Still here" } },
      });
    },
  );
});

it("deletes overlapping selections once and rejects the whole Undo when a root was restored", async () => {
  const h = await taskWorkspace();
  await h.create("root");
  await h.create("child", "root");
  await h.create("other");
  const ids = ["child", "root", "other"];
  const erase = () =>
    h.mutate("tasks.deleteMany", { ids, via: "Codex", reason: "Clear old Tasks" });
  const undo = (operationId: string) =>
    h.mutate("tasks.undoBulk", { operationId, via: "Codex", reason: "Restore selected Tasks" });
  const first = await erase();
  expect(first.result).toEqual({ deletedTaskIds: ["root", "child", "other"] });
  expect(first.changes).toHaveLength(3);
  const restored = await undo(first.mutationId);
  expect(restored.changes.map(({ entityId }) => entityId)).toEqual(["root", "child", "other"]);
  expect(await h.events("root")).toMatchObject({
    events: expect.arrayContaining(
      [
        { kind: "deleted", actorAccountId: "owner", via: "Codex", reason: "Clear old Tasks" },
        {
          kind: "restored",
          actorAccountId: "owner",
          via: "Codex",
          reason: "Restore selected Tasks",
        },
      ].map((event) => expect.objectContaining(event)),
    ),
  });
  const second = await erase();
  await h.mutate(RESTORE_TASK_MUTATION, { id: "other" });
  await h.mutate(DELETE_TASK_MUTATION, { id: "other" });
  await expect(undo(second.mutationId)).rejects.toThrow("Nothing was changed");
  await expect(h.info("root")).resolves.toMatchObject({ deletedInfo: { taskId: "root" } });
  await expect(h.info("child")).resolves.toMatchObject({ deletedInfo: { taskId: "child" } });
});
