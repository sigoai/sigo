import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import { openWorkspaceReplicaStore } from "../../apps/host-daemon/src/workspace-replica-store.ts";
import { createTestAccount } from "../../apps/server/test/accounts.ts";
import type { TestService } from "../../apps/server/test/service.ts";
import { createdPersonalAccessTokenSchema } from "../../contexts/accounts/src/contract.ts";
import {
  CREATE_PROJECT_MUTATION,
  UPDATE_PROJECT_MUTATION,
  workspaceInviteLinkSchema,
  workspaceSchema,
  workspaceSyncRpcBasePath,
} from "../../contexts/workspaces/src/contract.ts";
import { startLocalService } from "./account-fixture.ts";
import { runHostDaemon, runSigoCapture } from "./host-daemon-fixture.ts";

test.use({ trace: "off", screenshot: "off", video: "off" });
test.setTimeout(60_000);

async function issueToken(service: TestService, sessionToken: string) {
  const response = await service.fetch("/api/auth/personal-access-token/create", {
    method: "POST",
    headers: { Authorization: `Bearer ${sessionToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ name: "Project acceptance", expiresInDays: 30 }),
  });
  expect(response.status).toBe(200);
  return createdPersonalAccessTokenSchema.parse(await response.json()).token;
}

function cliEnvironment(root: string, origin: string, token: string) {
  return {
    ...process.env,
    HOME: root,
    HC_SOCKET: join(root, "unused-core.sock"),
    SIGO_CORE_SOCKETS: "[]",
    SIGO_DAEMON_MANAGED: "",
    SIGO_STATE_DIR: join(root, "state"),
    SIGO_SERVICE_ORIGIN: origin,
    SIGO_TOKEN: token,
    SIGO_WORKSPACE: "PAY",
  };
}

test("compiled CLI creates, lists, views and edits Project metadata through the Service", async () => {
  const root = mkdtempSync("/tmp/sigo-project-cli-");
  const { service } = await startLocalService({ webOrigin: "https://web.example.test" });
  try {
    const account = await createTestAccount(await service.d1());
    const response = await service.fetch("/v1/workspaces", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${account.sessionToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ name: "Payments", key: "PAY", color: "tile-1" }),
    });
    expect(response.status).toBe(201);
    const env = cliEnvironment(
      root,
      service.origin.origin,
      await issueToken(service, account.sessionToken),
    );

    const create = runSigoCapture(env, [
      "project",
      "create",
      "Payments v2",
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
        leadAccountId: account.accountId,
        repositories: ["github.com/acme/pay"],
      },
    });
    const list = runSigoCapture(env, ["project", "list", "--json"]);
    expect(list.code, list.output).toBe(0);
    expect(JSON.parse(list.stdout)).toMatchObject({
      cache: null,
      projects: [{ name: "Payments v2" }],
    });
    const edit = runSigoCapture(env, [
      "project",
      "edit",
      "Payments v2",
      "--status",
      "in_progress",
      "--target-date",
      "2027-01-14",
      "--json",
    ]);
    expect(edit.code, edit.output).toBe(0);
    expect(JSON.parse(edit.stdout)).toMatchObject({
      queued: false,
      project: { status: "in_progress", targetDate: "2027-01-14" },
    });
    const invalid = runSigoCapture(env, [
      "project",
      "edit",
      "Payments v2",
      "--repository",
      "/github.com/acme/local",
      "--json",
    ]);
    expect(invalid.code, invalid.output).toBe(2);
    const viewed = runSigoCapture(env, ["project", "view", "Payments v2", "--json"]);
    expect(viewed.code, viewed.output).toBe(0);
    expect(JSON.parse(viewed.stdout)).toMatchObject({
      cache: null,
      project: { summary: "Reconcile payments", status: "in_progress", targetDate: "2027-01-14" },
    });
  } finally {
    await service.dispose();
    rmSync(root, { recursive: true, force: true });
  }
});

test("compiled CLI upgrades Project history, replays offline writes, and keeps Guests read only", async () => {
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
      body: JSON.stringify({ name: "Payments", key: "PAY", color: "tile-1" }),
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
      service.fetch(`${workspaceSyncRpcBasePath(workspaceId)}/mutate`, {
        method: "POST",
        headers,
        body: JSON.stringify({ json: { mutationId, type, payload } }),
      });

    daemon = runHostDaemon(env, 15_000);
    await daemon.origin;
    await expect.poll(() => call(env, "list").code).toBe(0);
    const online = call(env, "create", "Original Project", "--status", "backlog");
    expect(online.code, online.output).toBe(0);
    expect(JSON.parse(online.stdout)).toMatchObject({
      queued: false,
      project: { name: "Original Project", status: "backlog" },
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
    let pending: z.infer<typeof queuedWrite> | undefined;
    await service.restart(async () => {
      const create = call(env, "create", "Offline Project", "--no-wait");
      expect(create.code, create.output).toBe(0);
      pending = queuedWrite.parse(JSON.parse(create.stdout));
      const edit = call(env, "edit", pending.id, "--status", "paused");
      expect(edit.code, edit.output).toBe(0);
      expect(JSON.parse(edit.stdout)).toMatchObject({ queued: true });
      const view = call(env, "view", pending.id);
      expect(view.code, view.output).toBe(0);
      expect(JSON.parse(view.stdout)).toMatchObject({
        cache: { syncedAt: expect.any(Number) },
        project: { id: pending.id, name: "Offline Project", status: "paused" },
      });
      await daemon?.stop();
      daemon = undefined;
      {
        using db = new DatabaseSync(replicaPath);
        // Recreate the previous replica schema and its cached cursor without the new collection.
        db.exec(`
          DELETE FROM replica_entities WHERE collection = 'project_events';
          ALTER TABLE replica_sync DROP COLUMN needs_content_snapshot;
          DELETE FROM schema_migrations WHERE namespace = 'workspace_replica' AND version = 4;
        `);
      }
      const replica = openWorkspaceReplicaStore(env.SIGO_STATE_DIR);
      try {
        const scope = { service: service.origin.origin, accountId: account.accountId };
        expect(replica.checkpoint(scope, workspaceId)).toBeUndefined();
        expect(
          replica.readContent(scope, {
            id: workspaceId,
            action: "project_view",
            reference: pending.id,
          }),
        ).toMatchObject({
          type: "project_view",
          cache: { syncedAt: expect.any(Number) },
          project: { id: pending.id, name: "Offline Project", status: "paused" },
        });
      } finally {
        replica.close();
      }
    });

    if (!pending) throw new Error("Expected a persisted Project mutation.");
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
    await expect.poll(hasOriginalProjectEvent).toBe(true);
    await expect
      .poll(() => call(live, "view", "Offline Project").stdout, { timeout: 15_000 })
      .toContain('"status":"paused"');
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
    const assign = call(live, "edit", projectId, "--lead", member.accountId);
    expect(assign.code, assign.output).toBe(0);
    expect(JSON.parse(assign.stdout)).toMatchObject({
      project: { leadAccountId: member.accountId },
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
    const denied = call(guestEnv, "edit", "Offline Project", "--status", "completed");
    expect(denied.code, denied.output).toBe(2);
    expect(JSON.parse(denied.stdout)).toMatchObject({
      error: { message: "Guests can only view this Workspace." },
    });
  } finally {
    await daemon?.stop();
    await service.dispose();
    rmSync(root, { recursive: true, force: true });
  }
});
