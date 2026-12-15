import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { openNodeSqliteStore, runNamespaceMigrations } from "@sigo/sqlite-store";
import { MOVE_TASK_MUTATION, createTaskResultSchema } from "@sigo/tasks/contract";
import { expect, it } from "vitest";

import { requestWorkspaceReplica } from "../src/workspace-replica-client.ts";
import { replicaSchema } from "../src/workspace-replica-schema.ts";
import { replicaDatabaseFile, workspaceScopeKey } from "../src/workspace-replica-scope.ts";
import { startWorkspaceReplica } from "../src/workspace-replica.ts";
import {
  LocalWorkspaceService,
  waitFor,
  type TestMember,
} from "./workspace-replica-test-service.ts";

it("refreshes a current legacy checkpoint and replays a lossless parent edit once", async () => {
  const root = mkdtempSync(join(tmpdir(), "sigo-replica-task-upgrade-"));
  const service = new LocalWorkspaceService();
  const owner: TestMember = {
    accountId: "acc_owner",
    bearer: "sigo_pat_owner",
    role: "owner",
    name: "Owner",
  };
  let stopReplica: (() => Promise<void>) | undefined;
  try {
    await service.start();
    service.registerToken(owner.bearer, owner.accountId);
    const workspaceId = crypto.randomUUID();
    const { workspace, kernel } = service.addWorkspace({
      id: workspaceId,
      key: "PAY",
      name: "Payments",
      owner,
    });
    const create = async (id: string, parentTaskId?: string) =>
      createTaskResultSchema.parse(
        (
          await service.createTask(workspaceId, owner.accountId, {
            id,
            title: id,
            ...(parentTaskId !== undefined && { parentTaskId }),
          })
        ).result,
      ).task;
    const rows = [
      await create("parent"),
      await create("first", "parent"),
      await create("second", "parent"),
      await create("third", "parent"),
    ];
    const order = await kernel.executeMutation({
      accountId: owner.accountId,
      mutationId: crypto.randomUUID(),
      type: MOVE_TASK_MUTATION,
      payload: { ids: ["second"], parentTaskId: "parent", beforeTaskId: "first" },
    });

    const scope = { service: service.origin, accountId: owner.accountId, receiptId: "rcpt_1" };
    const scopeId = workspaceScopeKey(scope);
    const convertedId = crypto.randomUUID();
    const unsafeId = crypto.randomUUID();
    const unsafe = { id: "first", parentTaskId: null, title: "Keep this title" };
    const database = openNodeSqliteStore(join(root, replicaDatabaseFile));
    try {
      runNamespaceMigrations(database, [
        { ...replicaSchema, migrations: replicaSchema.migrations.slice(0, 4) },
      ]);
      database.run(
        "INSERT INTO replica_scopes (id, service, synced_at) VALUES (?, ?, ?)",
        scopeId,
        service.origin,
        Date.now(),
      );
      database.run(
        "INSERT INTO replica_workspaces VALUES (?, ?, ?)",
        scopeId,
        workspaceId,
        JSON.stringify(workspace),
      );
      database.run(
        "INSERT INTO replica_sync (scope_id, workspace_id, seq, synced_at) VALUES (?, ?, ?, ?)",
        scopeId,
        workspaceId,
        order.seq,
        Date.now(),
      );
      for (const { sortKey: _key, ...row } of rows) {
        database.run(
          "INSERT INTO replica_entities VALUES (?, ?, 'tasks', ?, ?, ?)",
          scopeId,
          workspaceId,
          row.id,
          row.number,
          JSON.stringify(row),
        );
      }
      for (const [mutationId, payload] of [
        [convertedId, { id: "third", parentTaskId: null }],
        [unsafeId, unsafe],
      ] as const) {
        database.run(
          "INSERT INTO replica_outbox (scope_id, workspace_id, mutation_id, mutation, queued_at) VALUES (?, ?, ?, ?, ?)",
          scopeId,
          workspaceId,
          mutationId,
          JSON.stringify({ mutationId, type: "tasks.update", payload }),
          Date.now(),
        );
      }
    } finally {
      database.close();
    }

    const replica = await startWorkspaceReplica(root, {
      idleTimeoutMs: 100,
      readCredential: async () => ({
        accountId: owner.accountId,
        bearer: owner.bearer,
        receiptId: "rcpt_1",
      }),
    });
    stopReplica = () => replica.stop();
    const list = () =>
      requestWorkspaceReplica(root, {
        action: "task_list",
        service: service.origin,
        id: workspaceId,
        filters: {},
      });
    await waitFor(() =>
      service.mutateRequests.some(({ mutationId }) => mutationId === convertedId),
    );
    await expect.poll(list).toMatchObject({
      type: "task_list",
      tasks: expect.arrayContaining([
        expect.objectContaining({ id: "third", parentTaskId: null, sortKey: null }),
      ]),
    });
    const result = await list();
    if (result.type !== "task_list") throw new Error("Expected Task list");
    const [firstKey, secondKey] = ["first", "second"].map(
      (id) => result.tasks.find((task) => task.id === id)?.sortKey,
    );
    expect(
      typeof firstKey === "string" && typeof secondKey === "string" && secondKey < firstKey,
    ).toBe(true);
    expect(service.pullRequests).toContainEqual(
      expect.objectContaining({ sinceSeq: 0, mode: "snapshot" }),
    );
    expect(service.mutateRequests.filter(({ mutationId }) => mutationId === convertedId)).toEqual([
      expect.objectContaining({ type: MOVE_TASK_MUTATION }),
    ]);
    expect(service.mutateRequests.some(({ mutationId }) => mutationId === unsafeId)).toBe(false);

    service.offline = true;
    const offlineMoveId = crypto.randomUUID();
    await expect(
      requestWorkspaceReplica(root, {
        action: "mutate",
        service: service.origin,
        id: workspaceId,
        wait: false,
        mutation: {
          mutationId: offlineMoveId,
          type: MOVE_TASK_MUTATION,
          payload: { ids: ["third"], parentTaskId: "parent", beforeTaskId: "second" },
        },
      }),
    ).resolves.toMatchObject({ type: "mutation", queued: true });
    await expect(
      requestWorkspaceReplica(root, {
        action: "task_view",
        service: service.origin,
        id: workspaceId,
        taskId: "third",
      }),
    ).resolves.toMatchObject({
      type: "task_view",
      task: { id: "third", parentTaskId: "parent", sortKey: expect.any(String) },
    });
    service.offline = false;
    await waitFor(() =>
      service.mutateRequests.some(({ mutationId }) => mutationId === offlineMoveId),
    );

    const migrated = openNodeSqliteStore(join(root, replicaDatabaseFile));
    try {
      expect(
        migrated.get(
          "SELECT mutation, result, archived FROM replica_outbox WHERE mutation_id = ?",
          unsafeId,
        ),
      ).toMatchObject({
        mutation: JSON.stringify({ mutationId: unsafeId, type: "tasks.update", payload: unsafe }),
        result: expect.stringContaining("reapply"),
        archived: 1,
      });
    } finally {
      migrated.close();
    }
  } finally {
    await stopReplica?.();
    await service.stop();
    rmSync(root, { recursive: true, force: true });
  }
});
