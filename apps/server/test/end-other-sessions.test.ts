import assert from "node:assert/strict";

import { afterEach, test } from "vitest";

import { createTestAccount, createTestSession } from "./accounts.ts";
import { startService, type TestService } from "./service.ts";

let service: TestService | undefined;

afterEach(async () => {
  await service?.dispose();
  service = undefined;
});

// Desktop calls this route after a device is revoked, so it has to reach every session channel.
test("ending the other sessions covers apps, browsers and the CLI, and no other account", async () => {
  const running = await startService();
  service = running;
  const d1 = await running.d1();
  const owner = await createTestAccount(d1);
  const stranger = await createTestAccount(d1);
  const app = await createTestSession(d1, owner.accountId);
  const cli = await createTestSession(d1, owner.accountId, undefined, false);
  const status = async (token: string) =>
    (
      await running.fetch("/v1/account/sessions", {
        headers: { Authorization: `Bearer ${token}` },
      })
    ).status;
  assert.deepEqual(await Promise.all([app, cli].map(status)), [200, 200]);

  const ended = await running.fetch("/api/auth/revoke-other-sessions", {
    method: "POST",
    headers: { Authorization: `Bearer ${owner.sessionToken}`, "Content-Type": "application/json" },
    body: "{}",
  });
  assert.equal(ended.status, 200);

  assert.deepEqual(await Promise.all([app, cli].map(status)), [401, 401]);
  assert.equal(await status(owner.sessionToken), 200);
  assert.equal(await status(stranger.sessionToken), 200);
});
