import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { createTestAccount } from "../../apps/server/test/accounts.ts";
import { createdPersonalAccessTokenSchema } from "../../contexts/accounts/src/contract.ts";
import {
  workspaceInviteLinkSchema,
  workspaceSchema,
} from "../../contexts/workspaces/src/contract.ts";
import { startLocalService } from "./account-fixture.ts";
import { runHostDaemon, runSigoCapture } from "./host-daemon-fixture.ts";

test.use({ trace: "off", screenshot: "off", video: "off" });
test.setTimeout(60_000);

test("compiled CLI keeps Workspace reads offline, labels Guest access, and purges data on logout", async () => {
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

    const other = await createTestAccount(await service.d1(), { name: "Other Workspace owner" });
    const otherHeaders = { ...headers, Authorization: `Bearer ${other.sessionToken}` };
    const createdOther = await service.fetch("/v1/workspaces", {
      method: "POST",
      headers: otherHeaders,
      body: JSON.stringify({ name: "Operations", key: "OPS", color: "tile-2" }),
    });
    expect(createdOther.status).toBe(201);
    const { id } = workspaceSchema.parse(await createdOther.json());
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
    daemon = runHostDaemon(env, 15_000, true);
    await daemon.origin;
    expect(runSigoCapture(env, ["login", "--token", "--json"], token).code).toBe(0);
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

    await service.dispose();
    online = false;
    await daemon.stop();
    daemon = runHostDaemon(env, 15_000, true);
    await daemon.origin;
    const result = runSigoCapture(env, ["workspace", "view", "--json"]);
    expect(result.code, result.output).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({
      type: "workspace_view",
      workspace: { name: "Payments", key: "PAY", role: "owner" },
      cache: { syncedAt: expect.any(Number), ageMs: expect.any(Number) },
    });
    const override = { ...env, SIGO_WORKSPACE: "OPS" };
    const fromEnvironment = runSigoCapture(override, ["workspace", "view"]);
    expect(fromEnvironment.code, fromEnvironment.output).toBe(0);
    expect(fromEnvironment.stdout).toContain("Guest (can view only)");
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
    expect(readFileSync(replicaPath).includes("Payments")).toBe(true);
    const logout = runSigoCapture(env, ["logout", "--json"]);
    expect(logout.code, logout.output).toBe(0);
    const remaining = readFileSync(replicaPath);
    expect(remaining.includes("Payments")).toBe(false);
    expect(remaining.includes("Operations")).toBe(true);
    daemon = runHostDaemon(env, 15_000, true);
    await daemon.origin;
    expect(runSigoCapture(env, ["workspace", "list", "--json"]).code).toBe(3);
  } finally {
    runSigoCapture(env, ["logout", "--json"]);
    await daemon?.stop();
    if (online) await service.dispose();
    rmSync(root, { recursive: true, force: true });
  }
});
