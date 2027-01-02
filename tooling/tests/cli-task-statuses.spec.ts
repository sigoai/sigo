import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { expect, test } from "@playwright/test";

import { createTestAccount } from "../../apps/server/test/accounts.ts";
import type { TestService } from "../../apps/server/test/service.ts";
import { initialWorkspaceSyncRequest } from "../../apps/server/test/workspace-sync-request.ts";
import { createdPersonalAccessTokenSchema } from "../../contexts/accounts/src/contract.ts";
import { CREATE_TASK_MUTATION } from "../../contexts/tasks/src/contract.ts";
import {
  workspaceSchema,
  workspaceSyncRpcBasePath,
} from "../../contexts/workspaces/src/contract.ts";
import { startLocalService } from "./account-fixture.ts";
import { runHostDaemon, runSigoCapture } from "./host-daemon-fixture.ts";

async function mutateTask(
  service: TestService,
  workspaceId: string,
  headers: Record<string, string>,
  type: string,
  payload: object,
) {
  return service.fetch(
    `${workspaceSyncRpcBasePath(workspaceId)}/mutate`,
    initialWorkspaceSyncRequest(headers, { mutationId: crypto.randomUUID(), type, payload }),
  );
}

interface StatusRow {
  id: string;
  name: string;
  nameKey: string;
  description: string;
  color: string;
  category: string;
  position: number;
  roles: string[];
  mergedIntoId: string | null;
  deletedAt: number | null;
  [key: string]: unknown;
}

test.use({ trace: "off", screenshot: "off", video: "off" });
test.setTimeout(60_000);

// SIGO-1073: the compiled CLI resolves status names through merged/deleted statuses and uses the
// accepted role for `task done`, without showing a stale status as current.
test("compiled CLI resolves Task status roles, merges, and suggestions", async () => {
  const root = mkdtempSync("/tmp/sigo-cli-task-statuses-");
  const { service } = await startLocalService({ webOrigin: "https://web.example.test" });
  let serviceDisposed = false;
  let daemon: ReturnType<typeof runHostDaemon> | undefined;
  let logoutEnv: NodeJS.ProcessEnv | undefined;
  try {
    const account = await createTestAccount(await service.d1(), {
      name: "Task status acceptance",
    });
    const headers = {
      Authorization: `Bearer ${account.sessionToken}`,
      "Content-Type": "application/json",
    };
    const created = await service.fetch("/v1/workspaces", {
      method: "POST",
      headers,
      body: JSON.stringify({ name: "Payments", key: "PAY", address: "payments", color: "tile-1" }),
    });
    expect(created.status).toBe(201);
    const { id } = workspaceSchema.parse(await created.json());
    const task = { id: "payments-task", title: "Reconcile accounts" };
    expect((await mutateTask(service, id, headers, CREATE_TASK_MUTATION, task)).status).toBe(200);
    const issued = await service.fetch("/api/auth/personal-access-token/create", {
      method: "POST",
      headers,
      body: JSON.stringify({ name: "Task status acceptance", expiresInDays: 30 }),
    });
    expect(issued.status).toBe(200);
    const { token } = createdPersonalAccessTokenSchema.parse(await issued.json());
    const { SIGO_TOKEN: _token, SIGO_WORKSPACE: _selection, ...inherited } = process.env;
    const stateDir = join(root, "state");
    const env = {
      ...inherited,
      HC_SOCKET: join(root, "isolated-core.sock"),
      SIGO_CORE_SOCKETS: "[]",
      SIGO_DAEMON_MANAGED: "",
      SIGO_PORT: "0",
      SIGO_STATE_DIR: stateDir,
      SIGO_SERVICE_ORIGIN: service.origin.origin,
      SIGO_WORKSPACE: "PAY",
    };
    logoutEnv = env;

    daemon = runHostDaemon(env, 15_000);
    await daemon.origin;
    const login = runSigoCapture(env, ["login", "--token", "--json"], token);
    expect(login.code, login.output).toBe(0);
    await expect
      .poll(() => runSigoCapture(env, ["task", "view", "PAY-1", "--json"]).stdout)
      .toContain(task.title);
    await daemon.stop();
    daemon = undefined;
    await service.dispose();
    serviceDisposed = true;

    // Seed status edits in the Host daemon's synced replica while offline: the Service has no status
    // editing mutations yet, and this spec proves the CLI's resolution against the synced rows.
    const replicaPath = join(stateDir, "workspace-replica.sqlite");
    const db = new DatabaseSync(replicaPath);
    try {
      const rows = db
        .prepare(
          "SELECT scope_id, id, data FROM replica_entities WHERE workspace_id = ? AND collection = 'task_statuses'",
        )
        .all(id) as { scope_id: string; id: string; data: string }[];
      expect(rows).toHaveLength(8);
      const scopeId = rows[0]!.scope_id;
      const updateStatus = (statusId: string, patch: Partial<StatusRow>) => {
        const row = rows.find((candidate) => candidate.id === statusId);
        expect(row, `status ${statusId}`).toBeDefined();
        const next = { ...(JSON.parse(row!.data) as StatusRow), ...patch };
        db.prepare(
          "UPDATE replica_entities SET data = ? WHERE scope_id = ? AND workspace_id = ? AND collection = 'task_statuses' AND id = ?",
        ).run(JSON.stringify(next), scopeId, id, statusId);
      };
      const insertStatus = (status: StatusRow) => {
        db.prepare(
          "INSERT INTO replica_entities (scope_id, workspace_id, collection, id, number, data) VALUES (?, ?, 'task_statuses', ?, NULL, ?)",
        ).run(scopeId, id, status.id, JSON.stringify(status));
      };

      updateStatus("status_accepted", {
        name: "Shipped",
        nameKey: "shipped",
        description: "Work is finished",
        position: 1,
        roles: ["accepted"],
      });
      updateStatus("status_in_review", {
        name: "Staging",
        nameKey: "staging",
        description: "Ready for review",
        color: "label-teal",
        roles: ["review_requested"],
      });
      insertStatus({
        id: "status_closed",
        name: "Closed",
        nameKey: "closed",
        description: "",
        color: "label-teal",
        category: "completed",
        position: 0,
        roles: [],
        mergedIntoId: null,
        deletedAt: null,
        createdBy: "",
        updatedBy: "",
        createdAt: 0,
        updatedAt: 0,
      });
      insertStatus({
        id: "status_old_staging",
        name: "Old staging",
        nameKey: "old staging",
        description: "Former status",
        color: "label-gray",
        category: "started",
        position: 9,
        roles: [],
        mergedIntoId: "status_in_review",
        deletedAt: 1_700_000_000_000,
        createdBy: "",
        updatedBy: "",
        createdAt: 0,
        updatedAt: 0,
      });
      const taskRow = db
        .prepare(
          "SELECT data FROM replica_entities WHERE scope_id = ? AND workspace_id = ? AND collection = 'tasks' AND id = ?",
        )
        .get(scopeId, id, task.id) as { data: string };
      db.prepare(
        "UPDATE replica_entities SET data = ? WHERE scope_id = ? AND workspace_id = ? AND collection = 'tasks' AND id = ?",
      ).run(
        JSON.stringify({ ...JSON.parse(taskRow.data), statusId: "status_old_staging" }),
        scopeId,
        id,
        task.id,
      );
    } finally {
      db.close();
    }

    daemon = runHostDaemon(env, 15_000);
    await daemon.origin;

    const list = runSigoCapture(env, ["task", "list", "--json"]);
    expect(list.code, list.output).toBe(0);
    const listed = JSON.parse(list.stdout) as {
      tasks: Array<{ identifier: string; statusId: string }>;
      statuses: Array<{ id: string; name: string; color: string; description: string }>;
    };
    expect(listed.tasks).toEqual([
      expect.objectContaining({ identifier: "PAY-1", statusId: "status_in_review" }),
    ]);
    expect(listed.statuses.find((status) => status.id === "status_in_review")).toMatchObject({
      name: "Staging",
      color: "label-teal",
      description: "Ready for review",
    });
    expect(listed.statuses.find((status) => status.id === "status_accepted")).toMatchObject({
      name: "Shipped",
      description: "Work is finished",
    });
    expect(listed.statuses.some((status) => status.id === "status_old_staging")).toBe(false);
    expect(listed.statuses.some((status) => status.id === "status_closed")).toBe(true);

    const staleView = runSigoCapture(env, ["task", "view", "PAY-1", "--json"]);
    expect(staleView.code, staleView.output).toBe(0);
    expect(JSON.parse(staleView.stdout)).toMatchObject({
      task: { identifier: "PAY-1", statusId: "status_in_review" },
      status: {
        id: "status_in_review",
        name: "Staging",
        color: "label-teal",
        description: "Ready for review",
      },
    });
    const viewText = runSigoCapture(env, ["task", "view", "PAY-1"]);
    expect(viewText.code, viewText.output).toBe(0);
    expect(viewText.stdout).toContain("Status: Staging");
    expect(viewText.stdout).toContain("Status description: Ready for review");

    const filtered = runSigoCapture(env, ["task", "list", "--status", "Old staging", "--json"]);
    expect(filtered.code, filtered.output).toBe(0);
    expect(JSON.parse(filtered.stdout).tasks).toHaveLength(1);

    const empty = runSigoCapture(env, ["task", "list", "--status", "Closed", "--json"]);
    expect(empty.code, empty.output).toBe(0);
    expect(JSON.parse(empty.stdout).tasks).toEqual([]);

    const setByName = runSigoCapture(env, [
      "task",
      "edit",
      "PAY-1",
      "--status",
      "  ＳＨＩＰＰＥＤ  ",
      "--no-wait",
      "--json",
    ]);
    expect(setByName.code, setByName.output).toBe(0);
    expect(JSON.parse(setByName.stdout)).toMatchObject({ queued: true });
    expect(
      JSON.parse(runSigoCapture(env, ["task", "view", "PAY-1", "--json"]).stdout),
    ).toMatchObject({
      task: { statusId: "status_accepted" },
      status: { id: "status_accepted", name: "Shipped", description: "Work is finished" },
    });

    const setDeletedName = runSigoCapture(env, [
      "task",
      "edit",
      "PAY-1",
      "--status",
      "Old staging",
      "--no-wait",
      "--json",
    ]);
    expect(setDeletedName.code, setDeletedName.output).toBe(0);
    expect(
      JSON.parse(runSigoCapture(env, ["task", "view", "PAY-1", "--json"]).stdout),
    ).toMatchObject({
      task: { statusId: "status_in_review" },
      status: { id: "status_in_review", name: "Staging" },
    });

    const done = runSigoCapture(env, ["task", "done", "PAY-1", "--no-wait", "--json"]);
    expect(done.code, done.output).toBe(0);
    expect(JSON.parse(done.stdout)).toMatchObject({ operation: "done", queued: true });
    expect(
      JSON.parse(runSigoCapture(env, ["task", "view", "PAY-1", "--json"]).stdout),
    ).toMatchObject({
      task: { statusId: "status_accepted" },
      status: { id: "status_accepted", name: "Shipped", description: "Work is finished" },
    });

    for (const command of [["list"], ["edit", "PAY-1"]]) {
      const wrong = runSigoCapture(env, ["task", ...command, "--status", "Stagin", "--json"]);
      expect(wrong.code).toBe(2);
      const wrongJson = JSON.parse(wrong.stdout) as { error: { code: string; message: string } };
      expect(wrongJson.error.code).toBe("usage");
      expect(wrongJson.error.message).toContain("Unknown Task status");
      expect(wrongJson.error.message).toContain("Staging");
      expect(wrongJson.error.message).toContain("Ready for review");
    }
    expect(
      JSON.parse(runSigoCapture(env, ["task", "view", "PAY-1", "--json"]).stdout),
    ).toMatchObject({ task: { statusId: "status_accepted" } });
  } finally {
    if (logoutEnv) runSigoCapture(logoutEnv, ["logout", "--json"]);
    await daemon?.stop();
    if (!serviceDisposed) await service.dispose();
    rmSync(root, { recursive: true, force: true });
  }
});
