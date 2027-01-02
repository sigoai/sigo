import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import { createTestAccount } from "../../apps/server/test/accounts.ts";
import { initialWorkspaceSyncRequest } from "../../apps/server/test/workspace-sync-request.ts";
import {
  CREATE_TASK_MUTATION,
  DELETE_TASK_MUTATION,
  RESTORE_TASK_MUTATION,
  UPDATE_TASK_MUTATION,
} from "../../contexts/tasks/src/contract.ts";
import {
  CREATE_PROJECT_MUTATION,
  DELETE_PROJECT_MUTATION,
  RESTORE_PROJECT_MUTATION,
  PROJECT_EVENTS_COLLECTION,
  projectEventSchema,
  workspacePullOutputSchema,
  UPDATE_PROJECT_MUTATION,
  workspaceInviteLinkSchema,
  workspaceSchema,
  workspaceSyncRpcBasePath,
} from "../../contexts/workspaces/src/contract.ts";
import { startLocalService } from "./account-fixture.ts";
import { cliEnvironment, issueToken, withProjectCli } from "./cli-project-fixture.ts";
import { runHostDaemon, runSigoCapture } from "./host-daemon-fixture.ts";

test.use({ trace: "off", screenshot: "off", video: "off" });
test.setTimeout(120_000);

test("compiled CLI assigns a Task to an outcome, changes it and clears it", async () => {
  await withProjectCli((env, accountId) => {
    const createdProject = runSigoCapture(env, ["project", "create", "Receipts", "--json"]);
    expect(createdProject.code, createdProject.output).toBe(0);
    const shortId = z
      .object({ project: z.object({ shortId: z.string() }) })
      .parse(JSON.parse(createdProject.stdout)).project.shortId;
    const outcome = (...args: string[]) => {
      const result = runSigoCapture(env, ["project", "outcome", ...args, "--json"]);
      expect(result.code, result.output).toBe(0);
      return z.object({ id: z.uuid(), queued: z.literal(false) }).parse(JSON.parse(result.stdout))
        .id;
    };
    const first = outcome("add", shortId, "First");
    const second = outcome("add", shortId, "Second");
    const task = (...args: string[]) => {
      const result = runSigoCapture(env, ["task", ...args, "--json"]);
      expect(result.code, result.output).toBe(0);
      return JSON.parse(result.stdout);
    };
    const created = task(
      "create",
      "Check receipts",
      "--project",
      shortId,
      "--outcome",
      first,
      "--assignee",
      accountId,
    );
    expect(created.task).toMatchObject({
      outcomeId: first,
      assignee: { accountId },
    });
    const identifier = z.string().parse(created.task.identifier);
    for (const [value, outcomeId] of [
      [second, second],
      ["none", null],
      [first, first],
    ] as const) {
      expect(task("edit", identifier, "--outcome", value).task).toMatchObject({
        outcomeId,
        statusId: created.task.statusId,
        assignee: created.task.assignee,
      });
    }
    expect(task("view", identifier).task).toMatchObject({ outcomeId: first });
    outcome("delete", shortId, first);
    expect(task("view", identifier).task).toMatchObject({
      projectId: created.task.projectId,
      outcomeId: null,
    });
  });
});

test("compiled CLI creates, lists, views and edits Project metadata through the Service", async () => {
  await withProjectCli((env, accountId) => {
    const invalidStatus = runSigoCapture(env, [
      "project",
      "create",
      "Invalid",
      "--status",
      "backlog",
      "--json",
    ]);
    expect(invalidStatus.code).toBe(2);
    expect(JSON.parse(invalidStatus.stdout)).toMatchObject({
      error: {
        message: "Choose a Project status: planned, in_progress, paused, completed, or canceled.",
      },
    });
    const create = runSigoCapture(env, [
      "project",
      "create",
      "Payments v2",
      "--status",
      "planned",
      "--color",
      "tile-3",
      "--summary",
      "Reconcile payments",
      "--repository",
      "git@github.com:acme/pay.git",
      "--json",
    ]);
    expect(create.code, create.output).toBe(0);
    expect(JSON.parse(create.stdout)).toMatchObject({
      queued: false,
      project: {
        name: "Payments v2",
        summary: "Reconcile payments",
        status: "planned",
        color: "tile-3",
        leadAccountId: accountId,
        repositories: ["github.com/acme/pay"],
      },
    });
    const shortId = z
      .object({ project: z.object({ shortId: z.string().regex(/^[a-f0-9]{12}$/) }) })
      .parse(JSON.parse(create.stdout)).project.shortId;
    const outcome = (...args: string[]) => {
      const result = runSigoCapture(env, ["project", "outcome", ...args, "--json"]);
      expect(result.code, result.output).toBe(0);
      return z.object({ id: z.uuid(), queued: z.literal(false) }).parse(JSON.parse(result.stdout))
        .id;
    };
    const first = outcome("add", shortId, "First");
    const second = outcome("add", shortId, "Second");
    outcome("edit", shortId, first, "收据可下载");
    outcome("move", shortId, first, "--after", second);
    outcome("mark-met", shortId, first);
    const view = () =>
      JSON.parse(runSigoCapture(env, ["project", "view", shortId, "--json"]).stdout);
    expect(view()).toMatchObject({
      outcomes: [{ id: second }, { id: first, sentence: "收据可下载" }],
      progress: { completed: 1, total: 2, ratio: 0.5 },
    });
    outcome("reopen", shortId, first);
    expect(view()).toMatchObject({ progress: { completed: 0, total: 2, ratio: 0 } });
    outcome("delete", shortId, first);
    outcome("delete", shortId, second);
    expect(view()).toMatchObject({
      outcomes: [],
      progress: { completed: 0, total: 0, ratio: null },
    });

    const list = runSigoCapture(env, ["project", "list", "--json"]);
    expect(list.code, list.output).toBe(0);
    expect(JSON.parse(list.stdout)).toMatchObject({
      cache: null,
      projects: [{ name: "Payments v2" }],
    });
    for (const [marker, args] of [
      [{ CODEX_THREAD_ID: "0199" }, ["edit", shortId, "--status", "completed"]],
      [{}, ["delete", shortId, "--yes", "--via", "Codex"]],
    ] as const) {
      const denied = runSigoCapture({ ...env, ...marker }, ["project", ...args, "--json"]);
      expect(denied.code, denied.output).toBe(2);
      expect(JSON.parse(denied.stdout)).toMatchObject({
        error: {
          message: "A person must manage the Project. Ask the Project lead or a Workspace Owner.",
        },
      });
      expect(view()).toMatchObject({ project: { status: "planned", deletedAt: null } });
    }
    const edit = runSigoCapture(env, [
      "project",
      "edit",
      shortId,
      "--name",
      "Payments refresh",
      "--color",
      "tile-2",
      "--status",
      "in_progress",
      "--target-date",
      "2027-01-14",
      "--json",
    ]);
    expect(edit.code, edit.output).toBe(0);
    expect(JSON.parse(edit.stdout)).toMatchObject({
      queued: false,
      project: {
        name: "Payments refresh",
        color: "tile-2",
        status: "in_progress",
        targetDate: "2027-01-14",
      },
    });
    const invalid = runSigoCapture(env, [
      "project",
      "edit",
      shortId,
      "--repository",
      "/github.com/acme/local",
      "--json",
    ]);
    expect(invalid.code, invalid.output).toBe(2);
    const viewed = runSigoCapture(env, ["project", "view", `payments-v2-${shortId}`, "--json"]);
    expect(viewed.code, viewed.output).toBe(0);
    expect(JSON.parse(viewed.stdout)).toMatchObject({
      cache: null,
      project: { summary: "Reconcile payments", status: "in_progress", targetDate: "2027-01-14" },
    });
  });
});

test("compiled CLI projects Task outcome edits and deletion offline", async () => {
  await withProjectCli(async (env, _accountId, service) => {
    const daemon = runHostDaemon(env, 15_000);
    try {
      await daemon.origin;
      const project = (...args: string[]) => {
        const result = runSigoCapture(env, ["project", ...args, "--json"]);
        expect(result.code, result.output).toBe(0);
        return JSON.parse(result.stdout);
      };
      await expect.poll(() => runSigoCapture(env, ["project", "list", "--json"]).code).toBe(0);
      const projectIdForOutcomes = z.uuid().parse(project("create", "Receipts").project.id);
      const outcome = (...args: string[]) =>
        z.uuid().parse(project("outcome", args[0]!, projectIdForOutcomes, ...args.slice(1)).id);
      const first = outcome("add", "The first goal");
      const queuedWrite = z.object({ id: z.uuid(), mutationId: z.uuid(), queued: z.literal(true) });
      await service.restart(async () => {
        const next = outcome("add", "The next goal", "--no-wait");
        const task = (...args: string[]) => {
          const result = runSigoCapture(env, ["task", ...args, "--json"]);
          expect(result.code, result.output).toBe(0);
          return JSON.parse(result.stdout);
        };
        const rootTask = queuedWrite.parse(
          task(
            "create",
            "Check receipts",
            "--project",
            projectIdForOutcomes,
            "--outcome",
            next,
            "--no-wait",
          ),
        );
        const child = queuedWrite.parse(
          task("create", "Check totals", "--parent", rootTask.id, "--no-wait"),
        );
        expect(task("view", child.id).task).toMatchObject({ outcomeId: next });
        task("edit", rootTask.id, "--outcome", first, "--no-wait");
        expect(task("view", child.id).task).toMatchObject({ outcomeId: first });
        const leaf = queuedWrite.parse(
          task("create", "Check line items", "--parent", child.id, "--no-wait"),
        );
        task("edit", child.id, "--parent", "none", "--no-wait");
        expect(task("view", child.id).task).toMatchObject({
          parentTaskId: null,
          projectId: projectIdForOutcomes,
          outcomeId: first,
        });
        expect(task("view", leaf.id).task).toMatchObject({
          parentTaskId: child.id,
          projectId: projectIdForOutcomes,
          outcomeId: first,
        });
        outcome("delete", first, "--no-wait");
        expect(task("view", child.id).task).toMatchObject({
          projectId: projectIdForOutcomes,
          outcomeId: null,
        });
      });
    } finally {
      await daemon.stop();
    }
  });
});

test("compiled CLI replays offline writes, rebuilds an older replica, and keeps Guests read only", async () => {
  const root = mkdtempSync("/tmp/sigo-project-replica-");
  const { service } = await startLocalService({
    webOrigin: "https://web.example.test",
    persistRoot: join(root, "service"),
  });
  let daemon: ReturnType<typeof runHostDaemon> | undefined;
  try {
    const account = await createTestAccount(await service.d1());
    const headers = {
      Authorization: `Bearer ${account.sessionToken}`,
      "Content-Type": "application/json",
    };
    const response = await service.fetch("/v1/workspaces", {
      method: "POST",
      headers,
      body: JSON.stringify({ name: "Payments", key: "PAY", address: "payments", color: "tile-1" }),
    });
    expect(response.status).toBe(201);
    const { id: workspaceId } = workspaceSchema.parse(await response.json());
    const env = cliEnvironment(
      root,
      service.origin.origin,
      await issueToken(service, account.sessionToken),
    );
    const live = { ...env, SIGO_STATE_DIR: join(root, "daemonless-state") };
    const call = (state: typeof env, ...args: string[]) =>
      runSigoCapture(state, ["project", ...args, "--json"]);
    const mutate = (type: string, payload: object, mutationId: string = crypto.randomUUID()) =>
      service.fetch(
        `${workspaceSyncRpcBasePath(workspaceId)}/mutate`,
        initialWorkspaceSyncRequest(headers, { mutationId, type, payload }),
      );

    daemon = runHostDaemon(env, 15_000);
    await daemon.origin;
    await expect.poll(() => call(env, "list").code).toBe(0);
    const online = call(env, "create", "Original Project", "--status", "planned");
    expect(online.code, online.output).toBe(0);
    expect(JSON.parse(online.stdout)).toMatchObject({
      queued: false,
      project: { name: "Original Project", status: "planned" },
    });

    const replicaPath = join(env.SIGO_STATE_DIR, "workspace-replica.sqlite");
    const hasOriginalProjectEvent = () => {
      using db = new DatabaseSync(replicaPath, { readOnly: true });
      return db
        .prepare("SELECT data FROM replica_entities WHERE collection = 'project_events'")
        .all()
        .some(
          ({ data }) => typeof data === "string" && data.includes('"toValue":"Original Project"'),
        );
    };
    await expect.poll(hasOriginalProjectEvent).toBe(true);
    const queuedWrite = z.object({ id: z.uuid(), mutationId: z.uuid(), queued: z.literal(true) });
    const projectIdForOutcomes = z
      .object({ project: z.object({ id: z.uuid() }) })
      .parse(JSON.parse(online.stdout)).project.id;
    const outcome = (...args: string[]) => {
      const result = call(env, "outcome", args[0]!, projectIdForOutcomes, ...args.slice(1));
      expect(result.code, result.output).toBe(0);
      return z.object({ id: z.uuid() }).parse(JSON.parse(result.stdout)).id;
    };
    const first = outcome("add", "The first goal");
    const second = outcome("add", "The second goal");
    outcome("mark-met", first);
    const readOutcomes = () => JSON.parse(call(env, "view", projectIdForOutcomes).stdout);
    await expect
      .poll(readOutcomes)
      .toMatchObject({ progress: { completed: 1, total: 2, ratio: 0.5 } });
    let third: string | undefined;
    let pending: z.infer<typeof queuedWrite> | undefined;
    let lifecycleWrites: Array<{ type: string; mutationId: string }> = [];
    await service.restart(async () => {
      third = outcome("add", "The third goal", "--no-wait");
      outcome("delete", first, "--no-wait");
      outcome("edit", second, "The updated goal", "--no-wait");
      expect(readOutcomes()).toMatchObject({
        outcomes: [{ id: second, sentence: "The updated goal" }, { id: third }],
        progress: { completed: 0, total: 2, ratio: 0 },
      });
      outcome("move", third, "--before", second, "--no-wait");
      outcome("mark-met", third, "--no-wait");
      expect(readOutcomes()).toMatchObject({
        outcomes: [{ id: third, metBy: account.accountId }, { id: second }],
        progress: { completed: 1, total: 2, ratio: 0.5 },
      });
      outcome("reopen", third, "--no-wait");
      expect(readOutcomes()).toMatchObject({ progress: { completed: 0, total: 2, ratio: 0 } });
      const create = call(env, "create", "Offline Project", "--no-wait", "--via", "Codex");
      expect(create.code, create.output).toBe(0);
      pending = queuedWrite.parse(JSON.parse(create.stdout));
      {
        using db = new DatabaseSync(replicaPath, { readOnly: true });
        const queued = db
          .prepare("SELECT mutation FROM replica_outbox WHERE mutation_id = ?")
          .get(pending.mutationId);
        expect(JSON.parse(z.string().parse(queued?.mutation))).toMatchObject({
          payload: { via: "Codex", name: "Offline Project" },
        });
      }
      const edit = call(env, "edit", pending.id, "--status", "paused");
      expect(edit.code, edit.output).toBe(0);
      expect(JSON.parse(edit.stdout)).toMatchObject({ queued: true });
      const view = call(env, "view", pending.id);
      expect(view.code, view.output).toBe(0);
      expect(JSON.parse(view.stdout)).toMatchObject({
        cache: { syncedAt: expect.any(Number) },
        project: { id: pending.id, name: "Offline Project", status: "paused" },
      });
      const deleted = call(env, "delete", pending.id, "--yes", "--no-wait");
      expect(deleted.code, deleted.output).toBe(0);
      const deleteAck = queuedWrite.parse(JSON.parse(deleted.stdout));
      const hidden = call(env, "list");
      expect(JSON.parse(hidden.stdout)).toMatchObject({
        projects: [{ name: "Original Project" }],
      });
      const tombstone = call(env, "view", pending.id);
      expect(JSON.parse(tombstone.stdout)).toMatchObject({
        project: { deletedAt: expect.any(Number), deletedBy: account.accountId },
      });
      const restored = call(env, "restore", pending.id, "--no-wait");
      expect(restored.code, restored.output).toBe(0);
      const restoreAck = queuedWrite.parse(JSON.parse(restored.stdout));
      lifecycleWrites = [
        { type: DELETE_PROJECT_MUTATION, mutationId: deleteAck.mutationId },
        { type: RESTORE_PROJECT_MUTATION, mutationId: restoreAck.mutationId },
      ];
      await daemon?.stop();
      daemon = undefined;
    });

    if (!pending || !third) throw new Error("Expected persisted Project mutations.");
    const projectId = pending.id;
    const createPayload = { id: projectId, name: "Offline Project" };
    expect((await mutate(CREATE_PROJECT_MUTATION, createPayload, pending.mutationId)).status).toBe(
      200,
    );
    expect(
      (
        await mutate(UPDATE_PROJECT_MUTATION, {
          id: pending.id,
          summary: "Changed by another client",
        })
      ).status,
    ).toBe(200);
    daemon = runHostDaemon(env, 15_000);
    await daemon.origin;
    await expect.poll(() => call(env, "view", projectId).code).toBe(0);
    await expect
      .poll(() => call(live, "view", "Offline Project").stdout, { timeout: 15_000 })
      .toContain('"status":"paused"');
    await expect
      .poll(
        () => {
          const reply = call(live, "view", projectIdForOutcomes);
          if (reply.code !== 0) return;
          return JSON.parse(reply.stdout) as unknown;
        },
        { timeout: 15_000 },
      )
      .toMatchObject({
        outcomes: [
          { id: third, sentence: "The third goal", metAt: null, metBy: null },
          { id: second, sentence: "The updated goal", metAt: null, metBy: null },
        ],
        progress: { completed: 0, total: 2, ratio: 0 },
      });
    const final = call(live, "list");
    expect(final.code, final.output).toBe(0);
    expect(JSON.parse(final.stdout)).toMatchObject({
      projects: [
        { name: "Original Project" },
        {
          id: pending.id,
          name: "Offline Project",
          summary: "Changed by another client",
          status: "paused",
        },
      ],
    });
    const replay = await mutate(CREATE_PROJECT_MUTATION, createPayload, pending.mutationId);
    expect(replay.status).toBe(200);
    expect(await replay.json()).toMatchObject({ json: { deduplicated: true } });

    await expect
      .poll(
        async () => {
          const response = await service.fetch(
            `${workspaceSyncRpcBasePath(workspaceId)}/pull`,
            initialWorkspaceSyncRequest(headers, { sinceSeq: 0 }),
          );
          const snapshot = workspacePullOutputSchema.parse(
            z.object({ json: z.unknown() }).parse(await response.json()).json,
          );
          if (snapshot.mode !== "snapshot") throw new Error("Expected a fresh Workspace snapshot.");
          return (
            snapshot.collections.find((entry) => entry.collection === PROJECT_EVENTS_COLLECTION)
              ?.items ?? []
          )
            .map((entry) => projectEventSchema.parse(entry))
            .filter(
              (event) =>
                event.projectId === projectId && ["deleted", "restored"].includes(event.kind),
            )
            .map((event) => event.kind)
            .sort();
        },
        { timeout: 15_000 },
      )
      .toEqual(["deleted", "restored"]);
    expect(lifecycleWrites).toHaveLength(2);
    for (const { type, mutationId } of lifecycleWrites) {
      const response = await mutate(type, { id: projectId }, mutationId);
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ json: { deduplicated: true } });
    }

    // A replica from before contract versions, with a change that never reached the Service (ADR-0090).
    await service.restart(async () => {
      const queued = call(env, "edit", projectId, "--summary", "Queued before the update");
      expect(queued.code, queued.output).toBe(0);
      expect(JSON.parse(queued.stdout)).toMatchObject({ queued: true });
      await daemon?.stop();
      daemon = undefined;
      using db = new DatabaseSync(replicaPath);
      // The older replica contains just the pending change. Replaying the snapshot
      // migrations would otherwise leave earlier acknowledged writes unconfirmed.
      db.exec(`
        DELETE FROM replica_entities WHERE collection = 'project_events';
        DELETE FROM replica_outbox WHERE ack_seq IS NOT NULL;
        ALTER TABLE replica_sync DROP COLUMN needs_content_snapshot;
        DELETE FROM replica_outbox WHERE finished_at IS NOT NULL;
        ALTER TABLE replica_outbox DROP COLUMN archived;
        ALTER TABLE replica_outbox DROP COLUMN contract_version;
        ALTER TABLE replica_outbox DROP COLUMN told_at;
        DROP TRIGGER retire_workspace_write;
        DROP TABLE replica_retired_writes;
        ALTER TABLE replica_outbox DROP COLUMN recovery_generation;
        ALTER TABLE replica_workspaces DROP COLUMN recovery_generation;
        ALTER TABLE replica_workspaces DROP COLUMN resetting;
        DROP TABLE IF EXISTS replica_snapshot_staging;
        DROP TABLE replica_contract;
        DROP TABLE replica_rejected_starts;
        DROP INDEX replica_comment_threads_by_subject;
        DROP INDEX replica_comments_by_thread;
        DROP INDEX replica_deliveries_by_task;
        DROP INDEX replica_entity_number;
        CREATE INDEX replica_entity_number
          ON replica_entities(scope_id, workspace_id, collection, number);
        DELETE FROM schema_migrations WHERE namespace = 'workspace_replica' AND version >= 4;
      `);
    });
    expect(hasOriginalProjectEvent()).toBe(false);
    daemon = runHostDaemon(env, 15_000);
    await daemon.origin;
    await expect.poll(() => call(env, "view", projectId).code).toBe(0);
    await expect.poll(hasOriginalProjectEvent).toBe(true);
    for (const state of [env, live]) {
      expect(JSON.parse(call(state, "view", projectId).stdout)).toMatchObject({
        project: { summary: "Changed by another client", status: "paused" },
      });
    }
    {
      using db = new DatabaseSync(replicaPath, { readOnly: true });
      expect(
        db
          .prepare(
            "SELECT mutation, error_code, archived FROM replica_outbox WHERE error_code IS NOT NULL",
          )
          .all(),
      ).toEqual([
        {
          mutation: expect.stringContaining("Queued before the update"),
          error_code: "sync_contract_mismatch",
          archived: 1,
        },
      ]);
    }

    const member = await createTestAccount(await service.d1(), { name: "Project lead" });
    const invite = await service.fetch(`/v1/workspaces/${workspaceId}/invite-link`, {
      method: "PUT",
      headers,
      body: JSON.stringify({ enabled: true, role: "member", expires: "7d" }),
    });
    expect(invite.status).toBe(200);
    const invitation = workspaceInviteLinkSchema.parse(await invite.json());
    if (!invitation.enabled || !invitation.token) throw new Error("Member invite link missing.");
    const accepted = await service.fetch("/v1/workspaces/invite-link/join", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${member.sessionToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ token: invitation.token }),
    });
    expect(accepted.status).toBe(200);
    const assign = call(live, "edit", projectId, "--lead", "none");
    expect(assign.code, assign.output).toBe(0);
    expect(JSON.parse(assign.stdout)).toMatchObject({
      project: { leadAccountId: null },
    });
    const memberEnv = { ...live, SIGO_TOKEN: await issueToken(service, member.sessionToken) };
    const unconfirmed = call(live, "delete", projectId);
    expect(unconfirmed.code, unconfirmed.output).toBe(2);
    expect(JSON.parse(unconfirmed.stdout)).toMatchObject({
      error: { message: "This operation requires confirmation." },
    });
    const deleted = call(live, "delete", projectId, "--yes");
    expect(deleted.code, deleted.output).toBe(0);
    expect(JSON.parse(deleted.stdout)).toMatchObject({
      operation: "delete",
      queued: false,
      project: { deletedBy: account.accountId, deletedByName: account.name },
    });
    const deniedRestore = call(memberEnv, "restore", projectId);
    expect(deniedRestore.code, deniedRestore.output).toBe(2);
    expect(JSON.parse(deniedRestore.stdout)).toMatchObject({
      error: {
        message: "Only the Project lead or a Workspace Owner can do this.",
      },
    });
    for (const state of [env, live]) {
      const editDeleted = call(state, "edit", projectId, "--status", "completed");
      expect(editDeleted.code, editDeleted.output).toBe(2);
      expect(JSON.parse(editDeleted.stdout)).toMatchObject({
        error: { message: `Offline Project was deleted by ${account.name}.` },
      });
    }
    const restored = call(live, "restore", projectId);
    expect(restored.code, restored.output).toBe(0);
    expect(JSON.parse(restored.stdout)).toMatchObject({
      operation: "restore",
      queued: false,
      project: { deletedAt: null, deletedBy: null },
    });
    const demoted = await service.fetch(
      `/v1/workspaces/${workspaceId}/members/${member.accountId}/role`,
      { method: "PUT", headers, body: JSON.stringify({ role: "guest" }) },
    );
    expect(demoted.status).toBe(200);
    const guestEnv = { ...live, SIGO_TOKEN: await issueToken(service, member.sessionToken) };
    const visible = call(guestEnv, "view", "Offline Project");
    expect(visible.code, visible.output).toBe(0);
    expect(JSON.parse(visible.stdout)).toMatchObject({
      workspace: { role: "guest" },
      project: { id: pending.id, leadAccountId: null },
    });
    for (const args of [
      ["edit", "Offline Project", "--status", "completed"],
      ["delete", projectId, "--yes"],
      ["restore", projectId],
    ]) {
      const denied = call(guestEnv, ...args);
      expect(denied.code, denied.output).toBe(2);
      expect(JSON.parse(denied.stdout)).toMatchObject({
        error: { message: "Guests can only view and comment in this Workspace." },
      });
    }
  } finally {
    await daemon?.stop();
    await service.dispose();
    rmSync(root, { recursive: true, force: true });
  }
});

test("compiled CLI and the Workspace Task query expose inherited Project context as data", async () => {
  const root = mkdtempSync("/tmp/sigo-project-context-");
  const { service } = await startLocalService({
    webOrigin: "https://web.example.test",
    persistRoot: join(root, "service"),
  });
  let daemon: ReturnType<typeof runHostDaemon> | undefined;
  try {
    const account = await createTestAccount(await service.d1());
    const headers = {
      Authorization: `Bearer ${account.sessionToken}`,
      "Content-Type": "application/json",
    };
    const workspace = await service.fetch("/v1/workspaces", {
      method: "POST",
      headers,
      body: JSON.stringify({ name: "Payments", key: "PAY", address: "payments", color: "tile-1" }),
    });
    expect(workspace.status).toBe(201);
    const { id: workspaceId } = workspaceSchema.parse(await workspace.json());
    const projectId = crypto.randomUUID();
    const parentTaskId = crypto.randomUUID();
    const childTaskId = crypto.randomUUID();
    const descriptionMarkdown = "Verify the settlement flow.";
    const rpc = (method: string, json: object, auth = headers) =>
      service.fetch(
        `${workspaceSyncRpcBasePath(workspaceId)}/${method}`,
        initialWorkspaceSyncRequest(auth, json),
      );
    const mutate = async (type: string, payload: object) => {
      const response = await rpc("mutate", { type, payload, mutationId: crypto.randomUUID() });
      expect(response.status, await response.text()).toBe(200);
    };
    await mutate(CREATE_PROJECT_MUTATION, {
      id: projectId,
      name: "Settlement",
      color: "tile-4",
      repositories: ["github.com/acme/pay", "github.com/acme/docs"],
    });
    await mutate(CREATE_TASK_MUTATION, {
      id: parentTaskId,
      title: "Settlement flow",
      projectId,
      statusId: "status_accepted",
    });
    await mutate(CREATE_TASK_MUTATION, {
      id: childTaskId,
      parentTaskId,
      title: "Check reconciliation",
      descriptionSource: "markdown",
      descriptionMarkdown,
    });
    await mutate(CREATE_TASK_MUTATION, {
      id: crypto.randomUUID(),
      title: "Duplicate check",
      projectId,
      statusId: "status_duplicate",
    });
    const env = cliEnvironment(
      root,
      service.origin.origin,
      await issueToken(service, account.sessionToken),
    );
    const expected = {
      task: { id: childTaskId, parentTaskId, projectId, descriptionMarkdown },
      project: { id: projectId, defaultRepository: "github.com/acme/pay" },
      contentTrust: "untrusted",
    };
    const query = { type: "tasks.getContext", payload: { taskId: childTaskId } };
    const withContext = await rpc("query", query);
    expect(withContext.status).toBe(200);
    expect(await withContext.json()).toMatchObject({ json: { result: expected } });
    const outsider = await createTestAccount(await service.d1());
    const denied = await rpc("query", query, {
      ...headers,
      Authorization: `Bearer ${outsider.sessionToken}`,
    });
    expect(denied.status).toBe(404);

    const readTask = (state: typeof env, ref: string = childTaskId) =>
      runSigoCapture(state, ["task", "view", ref, "--json"]);
    const liveView = readTask(env, "PAY-2");
    expect(liveView.code, liveView.output).toBe(0);
    expect(JSON.parse(liveView.stdout)).toMatchObject({ ...expected, cache: null });
    const readProject = (state: typeof env) =>
      runSigoCapture(state, ["project", "view", projectId, "--json"]);
    const directProject = readProject(env);
    expect(directProject.code, directProject.output).toBe(0);
    expect(JSON.parse(directProject.stdout)).toMatchObject({
      project: { color: "tile-4" },
      progress: { completed: 0, total: 0, ratio: null },
    });
    const plain = runSigoCapture(env, ["project", "view", projectId]);
    expect(plain.code, plain.output).toBe(0);
    expect(plain.stdout).toContain("Settlement");
    for (const output of [plain.stdout, liveView.stdout, directProject.stdout]) {
      expect(output).not.toContain("briefMarkdown");
    }

    const live = { ...env, SIGO_STATE_DIR: join(root, "daemonless-state") };
    daemon = runHostDaemon(env, 15_000);
    await daemon.origin;
    await expect.poll(() => readTask(env).code).toBe(0);
    expect(JSON.parse(readTask(env).stdout)).toMatchObject({
      ...expected,
      cache: { syncedAt: expect.any(Number) },
    });
    expect(JSON.parse(readProject(env).stdout)).toMatchObject({
      project: { color: "tile-4" },
      progress: { completed: 0, total: 0, ratio: null },
    });
    expect(readTask(env).stdout).not.toContain("briefMarkdown");
    expect(readProject(env).stdout).not.toContain("briefMarkdown");
    await mutate(DELETE_TASK_MUTATION, { id: parentTaskId, subtree: true });
    await expect
      .poll(() => JSON.parse(readProject(env).stdout))
      .toMatchObject({
        progress: { completed: 0, total: 0, ratio: null },
      });
    await mutate(RESTORE_TASK_MUTATION, { id: parentTaskId });
    await expect
      .poll(() => JSON.parse(readProject(env).stdout))
      .toMatchObject({
        progress: { completed: 0, total: 0, ratio: null },
      });
    expect(JSON.parse(readTask(env).stdout)).toMatchObject(expected);
    await mutate(DELETE_PROJECT_MUTATION, { id: projectId });
    expect(JSON.parse(readTask(live).stdout)).toMatchObject({ project: null });
    await expect.poll(() => JSON.parse(readTask(env).stdout)).toMatchObject({ project: null });
    await mutate(RESTORE_PROJECT_MUTATION, { id: projectId });
    await expect.poll(() => JSON.parse(readTask(env).stdout)).toMatchObject(expected);

    await service.restart(async () => {
      const started = runSigoCapture(env, [
        "task",
        "edit",
        "PAY-2",
        "--status",
        "In progress",
        "--no-wait",
        "--json",
      ]);
      expect(started.code, started.output).toBe(0);
      expect(JSON.parse(started.stdout)).toMatchObject({ queued: true });
      expect(JSON.parse(readProject(env).stdout)).toMatchObject({
        project: { status: "in_progress" },
        cache: { syncedAt: expect.any(Number) },
      });
    });
    await expect
      .poll(() => JSON.parse(readProject(live).stdout), { timeout: 15_000 })
      .toMatchObject({
        project: { status: "in_progress" },
      });
    await mutate(UPDATE_TASK_MUTATION, { id: parentTaskId, projectId: null });
    const reassigned = await rpc("query", query);
    expect(await reassigned.json()).toMatchObject({
      json: { result: { task: { projectId: null }, project: null } },
    });
  } finally {
    await daemon?.stop();
    await service.dispose();
    rmSync(root, { recursive: true, force: true });
  }
});
