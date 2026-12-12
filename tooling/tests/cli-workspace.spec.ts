import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { createTestAccount } from "../../apps/server/test/accounts.ts";
import type { TestService } from "../../apps/server/test/service.ts";
import { createdPersonalAccessTokenSchema } from "../../contexts/accounts/src/contract.ts";
import {
  CREATE_TASK_MUTATION,
  DELETE_TASK_MUTATION,
  UPDATE_TASK_MUTATION,
} from "../../contexts/tasks/src/contract.ts";
import {
  workspaceInviteLinkSchema,
  workspaceSchema,
  workspaceSyncRpcBasePath,
} from "../../contexts/workspaces/src/contract.ts";
import { startLocalService } from "./account-fixture.ts";
import { runHostDaemon, runSigoCapture } from "./host-daemon-fixture.ts";
import { activeWorkerPids, stageWorkerRelease } from "./worker-upgrade-fixture.ts";

async function mutateTask(
  service: TestService,
  workspaceId: string,
  headers: Record<string, string>,
  type: string,
  payload: object,
) {
  return service.fetch(`${workspaceSyncRpcBasePath(workspaceId)}/mutate`, {
    method: "POST",
    headers,
    body: JSON.stringify({ json: { mutationId: crypto.randomUUID(), type, payload } }),
  });
}

test.use({ trace: "off", screenshot: "off", video: "off" });
test.setTimeout(60_000);

test("compiled CLI keeps Task reads offline, applies Service changes, and isolates replica data", async () => {
  const root = mkdtempSync("/tmp/sigo-cli-workspace-");
  const { service } = await startLocalService({ webOrigin: "https://web.example.test" });
  const { SIGO_TOKEN: _token, SIGO_WORKSPACE: _selection, ...inherited } = process.env;
  const env = {
    ...inherited,
    HC_SOCKET: join(root, "isolated-core.sock"),
    SIGO_CORE_SOCKETS: "[]",
    SIGO_DAEMON_MANAGED: "",
    SIGO_PORT: "0",
    SIGO_STATE_DIR: join(root, "state"),
    SIGO_SERVICE_ORIGIN: service.origin.origin,
  };
  let daemon: ReturnType<typeof runHostDaemon> | undefined;
  let online = true;

  try {
    const account = await createTestAccount(await service.d1(), { name: "Workspace test owner" });
    const headers = {
      Authorization: `Bearer ${account.sessionToken}`,
      "Content-Type": "application/json",
    };
    const created = await service.fetch("/v1/workspaces", {
      method: "POST",
      headers,
      body: JSON.stringify({ name: "Payments", key: "PAY", color: "tile-1" }),
    });
    expect(created.status).toBe(201);
    const payments = workspaceSchema.parse(await created.json());
    const task = { id: "payments-task", title: "Settle a payment", priority: "high" };
    expect(
      (await mutateTask(service, payments.id, headers, CREATE_TASK_MUTATION, task)).status,
    ).toBe(200);

    const other = await createTestAccount(await service.d1(), { name: "Other Workspace owner" });
    const otherHeaders = { ...headers, Authorization: `Bearer ${other.sessionToken}` };
    const createdOther = await service.fetch("/v1/workspaces", {
      method: "POST",
      headers: otherHeaders,
      body: JSON.stringify({ name: "Operations", key: "OPS", color: "tile-2" }),
    });
    expect(createdOther.status).toBe(201);
    const { id } = workspaceSchema.parse(await createdOther.json());
    const otherTask = { id: "operations-task", title: "Check connected operations" };
    expect(
      (await mutateTask(service, id, otherHeaders, CREATE_TASK_MUTATION, otherTask)).status,
    ).toBe(200);
    const invite = await service.fetch(`/v1/workspaces/${id}/invite-link`, {
      method: "PUT",
      headers: otherHeaders,
      body: JSON.stringify({ enabled: true, role: "guest", expires: "7d" }),
    });
    expect(invite.status).toBe(200);
    const inviteLink = workspaceInviteLinkSchema.parse(await invite.json());
    if (!inviteLink.enabled || !inviteLink.token) throw new Error("Guest invite link missing.");
    const joinGuest = await service.fetch("/v1/workspaces/invite-link/join", {
      method: "POST",
      headers,
      body: JSON.stringify({ token: inviteLink.token }),
    });
    expect(joinGuest.status).toBe(200);

    const issued = await service.fetch("/api/auth/personal-access-token/create", {
      method: "POST",
      headers,
      body: JSON.stringify({ name: "Workspace replica acceptance", expiresInDays: 30 }),
    });
    expect(issued.status).toBe(200);
    const { token } = createdPersonalAccessTokenSchema.parse(await issued.json());
    daemon = runHostDaemon(env, 15_000);
    await daemon.origin;
    const login = runSigoCapture(env, ["login", "--token", "--json"], token);
    expect(login.code, login.output).toBe(0);
    await expect
      .poll(() => JSON.parse(runSigoCapture(env, ["workspace", "list", "--json"]).stdout), {
        timeout: 5_000,
      })
      .toMatchObject({
        schemaVersion: 1,
        type: "workspace_list",
        workspaces: [
          { key: "OPS", role: "guest" },
          { key: "PAY", role: "owner" },
        ],
      });

    const issuedOther = await service.fetch("/api/auth/personal-access-token/create", {
      method: "POST",
      headers: otherHeaders,
      body: JSON.stringify({ name: "Transient account acceptance", expiresInDays: 30 }),
    });
    expect(issuedOther.status).toBe(200);
    const otherToken = createdPersonalAccessTokenSchema.parse(await issuedOther.json()).token;
    const otherEnv = { ...env, SIGO_TOKEN: otherToken };
    await expect
      .poll(() => JSON.parse(runSigoCapture(otherEnv, ["workspace", "list", "--json"]).stdout), {
        timeout: 5_000,
      })
      .toMatchObject({ workspaces: [{ key: "OPS", role: "owner" }] });

    const selected = runSigoCapture(env, ["workspace", "use", "PAY", "--json"]);
    expect(selected.code, selected.output).toBe(0);

    await expect
      .poll(() => JSON.parse(runSigoCapture(env, ["task", "list", "--json"]).stdout))
      .toMatchObject({
        schemaVersion: 1,
        type: "task_list",
        workspace: { key: "PAY", role: "owner" },
        tasks: [{ identifier: "PAY-1", title: task.title }],
        cache: { syncedAt: expect.any(Number), ageMs: expect.any(Number) },
      });

    const guest = runSigoCapture(env, ["task", "view", "ops-1"]);
    expect(guest.code, guest.output).toBe(0);
    expect(guest.stdout).toContain(otherTask.title);
    expect(guest.stdout).toContain("Guest (can view only)");
    expect(
      (
        await mutateTask(service, id, headers, UPDATE_TASK_MUTATION, {
          id: otherTask.id,
          title: "Refused update",
        })
      ).status,
    ).toBe(403);

    const updatedTitle = "Reconcile a payment from the stream";
    expect(
      (
        await mutateTask(service, payments.id, headers, UPDATE_TASK_MUTATION, {
          id: task.id,
          title: updatedTitle,
        })
      ).status,
    ).toBe(200);
    await expect
      .poll(() => runSigoCapture(env, ["task", "view", "PAY-1"]).stdout)
      .toContain(updatedTitle);

    const temporaryTask = { id: "temporary-task", title: "Delete this Task" };
    expect(
      (await mutateTask(service, payments.id, headers, CREATE_TASK_MUTATION, temporaryTask)).status,
    ).toBe(200);
    await expect
      .poll(() => runSigoCapture(env, ["task", "view", "PAY-2"]).stdout)
      .toContain(temporaryTask.title);
    expect(
      (
        await mutateTask(service, payments.id, headers, DELETE_TASK_MUTATION, {
          id: temporaryTask.id,
        })
      ).status,
    ).toBe(200);
    await expect.poll(() => runSigoCapture(env, ["task", "view", "PAY-2", "--json"]).code).toBe(2);

    await daemon.stop();
    const resumedTitle = "Finish reconciliation after restart";
    expect(
      (
        await mutateTask(service, payments.id, headers, UPDATE_TASK_MUTATION, {
          id: task.id,
          title: resumedTitle,
        })
      ).status,
    ).toBe(200);
    daemon = runHostDaemon(env, 15_000);
    await daemon.origin;
    await expect
      .poll(() => runSigoCapture(env, ["task", "view", "PAY-1"]).stdout)
      .toContain(resumedTitle);

    await expect
      .poll(() => runSigoCapture(env, ["task", "view", "OPS-1"]).stdout)
      .toContain("Guest (can view only)");
    await expect
      .poll(() => runSigoCapture(otherEnv, ["task", "view", "OPS-1"]).stdout)
      .toContain(otherTask.title);
    const removed = await service.fetch(`/v1/workspaces/${id}/members/${account.accountId}`, {
      method: "DELETE",
      headers: otherHeaders,
    });
    expect(removed.ok).toBe(true);
    await expect.poll(() => runSigoCapture(env, ["task", "view", "OPS-1", "--json"]).code).toBe(2);
    expect(runSigoCapture(otherEnv, ["task", "view", "OPS-1"]).stdout).toContain(otherTask.title);

    const onlineTask = JSON.parse(runSigoCapture(env, ["task", "view", "PAY-1", "--json"]).stdout);
    await service.dispose();
    online = false;
    await daemon.stop();
    daemon = runHostDaemon(env, 15_000);
    await daemon.origin;
    const result = runSigoCapture(env, ["workspace", "view", "--json"]);
    expect(result.code, result.output).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({
      type: "workspace_view",
      workspace: { name: "Payments", key: "PAY", role: "owner" },
      cache: { syncedAt: expect.any(Number), ageMs: expect.any(Number) },
    });
    const offlineView = runSigoCapture(env, ["task", "view", "pay-1", "--json"]);
    expect(offlineView.code, offlineView.output).toBe(0);
    expect(JSON.parse(offlineView.stdout)).toMatchObject({
      type: "task_view",
      task: { identifier: "PAY-1", title: resumedTitle },
      cache: { syncedAt: onlineTask.cache.syncedAt, ageMs: expect.any(Number) },
    });
    const offlineList = runSigoCapture(env, [
      "task",
      "list",
      "--status",
      "planned",
      "--priority",
      "high",
      "--owner",
      "unassigned",
      "--search",
      "after restart",
    ]);
    expect(offlineList.code, offlineList.output).toBe(0);
    expect(offlineList.stdout).toContain("PAY-1");
    expect(offlineList.stdout).toContain("Local replica as of");
    const noMatch = runSigoCapture(env, ["task", "list", "--priority", "low", "--json"]);
    expect(JSON.parse(noMatch.stdout)).toMatchObject({ tasks: [] });

    const override = { ...env, SIGO_WORKSPACE: "OPS" };
    expect(runSigoCapture(override, ["workspace", "view", "--json"]).code).toBe(2);
    const fromFlag = runSigoCapture(override, [
      "workspace",
      "view",
      "--workspace",
      "PAY",
      "--json",
    ]);
    expect(fromFlag.code, fromFlag.output).toBe(0);
    expect(JSON.parse(fromFlag.stdout)).toMatchObject({ workspace: { key: "PAY" } });

    await daemon.stop();
    const replicaPath = join(env.SIGO_STATE_DIR, "workspace-replica.sqlite");
    expect(readFileSync(replicaPath).includes(resumedTitle)).toBe(true);
    const logout = runSigoCapture(env, ["logout", "--json"]);
    expect(logout.code, logout.output).toBe(0);
    const remaining = readFileSync(replicaPath);
    expect(remaining.includes("Payments")).toBe(false);
    expect(remaining.includes(resumedTitle)).toBe(false);
    expect(remaining.includes(otherTask.title)).toBe(true);
    daemon = runHostDaemon(env, 15_000);
    await daemon.origin;
    expect(runSigoCapture(env, ["task", "list", "--json"]).code).toBe(3);
  } finally {
    runSigoCapture(env, ["logout", "--json"]);
    await daemon?.stop();
    if (online) await service.dispose();
    rmSync(root, { recursive: true, force: true });
  }
});

test("compiled CLI promotes the Workspace replica worker and resumes its local Task reads", async () => {
  const root = mkdtempSync("/tmp/sigo-cli-replica-upgrade-");
  const { service } = await startLocalService({ webOrigin: "https://web.example.test" });
  let daemon: ReturnType<typeof runHostDaemon> | undefined;

  try {
    const account = await createTestAccount(await service.d1(), { name: "Replica upgrade owner" });
    const headers = {
      Authorization: `Bearer ${account.sessionToken}`,
      "Content-Type": "application/json",
    };
    const created = await service.fetch("/v1/workspaces", {
      method: "POST",
      headers,
      body: JSON.stringify({ name: "Release", key: "REL", color: "tile-1" }),
    });
    expect(created.status).toBe(201);
    const { id } = workspaceSchema.parse(await created.json());
    const task = { id: "release-task", title: "Check the release" };
    expect((await mutateTask(service, id, headers, CREATE_TASK_MUTATION, task)).status).toBe(200);
    const issued = await service.fetch("/api/auth/personal-access-token/create", {
      method: "POST",
      headers,
      body: JSON.stringify({ name: "Worker upgrade acceptance", expiresInDays: 30 }),
    });
    expect(issued.status).toBe(200);
    const { token } = createdPersonalAccessTokenSchema.parse(await issued.json());
    const env = {
      ...process.env,
      HOME: root,
      HC_SOCKET: join(root, "isolated-core.sock"),
      SIGO_CORE_SOCKETS: "[]",
      SIGO_DAEMON_MANAGED: "",
      SIGO_PORT: "0",
      SIGO_STATE_DIR: join(root, "state"),
      SIGO_SERVICE_ORIGIN: service.origin.origin,
      SIGO_TOKEN: token,
    };

    const host = runHostDaemon(env, 15_000);
    daemon = host;
    await host.origin;
    const readTask = () => runSigoCapture(env, ["task", "view", "REL-1"]).stdout;
    await expect.poll(readTask).toContain(task.title);
    const [previous] = activeWorkerPids(host.output(), "Replica");
    expect(previous).toBeDefined();
    const activeRuntime = activeWorkerPids(host.output(), "Runtime");
    const activeAccess = activeWorkerPids(host.output(), "Access");

    stageWorkerRelease(root, "broken", "replica-missing-storage");
    if (!host.pid) throw new Error("Missing supervisor PID.");
    process.kill(host.pid, "SIGHUP");
    await expect.poll(host.output).toContain("The Replica schema changed");
    expect(activeWorkerPids(host.output(), "Replica")).toEqual([previous]);
    expect(activeWorkerPids(host.output(), "Runtime")).toEqual(activeRuntime);
    expect(activeWorkerPids(host.output(), "Access")).toEqual(activeAccess);
    expect(readTask()).toContain(task.title);

    stageWorkerRelease(root, "candidate");
    process.kill(host.pid, "SIGHUP");
    await expect.poll(() => activeWorkerPids(host.output(), "Replica")).toHaveLength(2);
    const replacement = activeWorkerPids(host.output(), "Replica")[1];
    if (!replacement) throw new Error("Missing candidate Replica worker PID.");
    expect(replacement).not.toBe(previous);
    expect(readTask()).toContain(task.title);

    process.kill(replacement, "SIGTERM");
    await expect.poll(() => activeWorkerPids(host.output(), "Replica")).toHaveLength(3);
    expect(activeWorkerPids(host.output(), "Runtime")).toHaveLength(2);
    expect(readTask()).toContain(task.title);

    const updatedTitle = "Continue the release after promotion";
    expect(
      (
        await mutateTask(service, id, headers, UPDATE_TASK_MUTATION, {
          id: task.id,
          title: updatedTitle,
        })
      ).status,
    ).toBe(200);
    await expect.poll(readTask).toContain(updatedTitle);
  } finally {
    await daemon?.stop();
    await service.dispose();
    rmSync(root, { recursive: true, force: true });
  }
});
