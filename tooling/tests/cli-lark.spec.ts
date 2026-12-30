import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { createTestAccount } from "../../apps/server/test/accounts.ts";
import { addWorkspaceMember, seedWorkspaces } from "../../apps/server/test/workspaces.ts";
import { createdPersonalAccessTokenSchema } from "../../contexts/accounts/src/contract.ts";
import { startLocalService } from "./account-fixture.ts";
import { runSigoCapture } from "./host-daemon-fixture.ts";

test.use({ trace: "off", screenshot: "off", video: "off" });
test.setTimeout(60_000);

test("CLI reports paused access and the Workspace verification link", async () => {
  const root = mkdtempSync("/tmp/sigo-cli-paused-");
  const { service } = await startLocalService({
    webOrigin: "https://web.example.test",
    bindings: { SIGO_LARK_ENABLED: "true" },
  });
  try {
    const db = await service.d1();
    const owner = await createTestAccount(db);
    const member = await createTestAccount(db);
    const id = crypto.randomUUID();
    await seedWorkspaces(db, owner, [{ id, name: "Payments", key: "PAY" }]);
    await addWorkspaceMember(db, id, member);
    const connection = crypto.randomUUID();
    await db.batch([
      db
        .prepare(
          "INSERT INTO lark_apps (id, region, app_id, tenant_key, company, encrypted_secret) VALUES (?, 'lark', 'cli_example', 'tenant', 'Acme', 'example')",
        )
        .bind(connection),
      db
        .prepare(
          "INSERT INTO workspace_lark_apps (workspace_id, connection_id, enabled_at) VALUES (?, ?, ?)",
        )
        .bind(id, connection, Date.now() - 8 * 86400000),
      db
        .prepare(
          "UPDATE workspace_memberships SET paused = 1 WHERE workspace_id = ? AND account_id = ?",
        )
        .bind(id, member.accountId),
    ]);
    const issued = await service.fetch("/api/auth/personal-access-token/create", {
      method: "POST",
      headers: {
        Authorization: "Bearer " + member.sessionToken,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ name: "Paused Workspace", expiresInDays: 30 }),
    });
    const { token } = createdPersonalAccessTokenSchema.parse(await issued.json());
    const env = {
      ...process.env,
      HOME: root,
      SIGO_STATE_DIR: join(root, "state"),
      SIGO_SERVICE_ORIGIN: service.origin.origin,
      SIGO_TOKEN: token,
      SIGO_WORKSPACE: "PAY",
    };
    for (const args of [
      ["workspace", "view", id],
      ["task", "list"],
      ["document", "list"],
      ["project", "list"],
    ]) {
      const result = runSigoCapture(env, [...args, "--json"]);
      expect(result.code).not.toBe(0);
      const { error } = JSON.parse(result.stdout);
      expect(error.message).toContain("paused");
      expect(error.next).toContain("Continue with Lark");
      expect(error.next).toContain(service.origin.origin + "/v1/lark/verify?workspaceId=" + id);
    }
  } finally {
    await service.dispose();
    rmSync(root, { force: true, recursive: true });
  }
});
