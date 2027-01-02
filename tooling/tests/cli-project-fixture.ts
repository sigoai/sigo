import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect } from "@playwright/test";

import { createTestAccount } from "../../apps/server/test/accounts.ts";
import type { TestService } from "../../apps/server/test/service.ts";
import { createdPersonalAccessTokenSchema } from "../../contexts/accounts/src/contract.ts";
import { startLocalService } from "./account-fixture.ts";

export async function issueToken(service: TestService, sessionToken: string) {
  const response = await service.fetch("/api/auth/personal-access-token/create", {
    method: "POST",
    headers: { Authorization: `Bearer ${sessionToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ name: "Project acceptance", expiresInDays: 30 }),
  });
  expect(response.status).toBe(200);
  return createdPersonalAccessTokenSchema.parse(await response.json()).token;
}

export function cliEnvironment(root: string, origin: string, token: string) {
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

export async function withProjectCli(
  run: (
    env: ReturnType<typeof cliEnvironment>,
    accountId: string,
    service: TestService,
  ) => void | Promise<void>,
) {
  const root = mkdtempSync("/tmp/sigo-project-cli-");
  const { service } = await startLocalService({
    webOrigin: "https://web.example.test",
    persistRoot: join(root, "service"),
  });
  try {
    const account = await createTestAccount(await service.d1());
    const response = await service.fetch("/v1/workspaces", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${account.sessionToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ name: "Payments", key: "PAY", address: "payments", color: "tile-1" }),
    });
    expect(response.status).toBe(201);
    const env = cliEnvironment(
      root,
      service.origin.origin,
      await issueToken(service, account.sessionToken),
    );

    await run(env, account.accountId, service);
  } finally {
    await service.dispose();
    rmSync(root, { recursive: true, force: true });
  }
}
