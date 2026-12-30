// The built sigo-server in Miniflare refuses to sync rows that break the client contract (ADR-0090).
import { fileURLToPath } from "node:url";

import {
  WORKSPACE_SYNC_CONTRACT_HEADER,
  WORKSPACE_SYNC_CONTRACT_VERSION,
  workspaceSyncRpcBasePath,
} from "@sigo/workspaces/contract";
import { afterEach, expect, it } from "vitest";
import { unstable_getMiniflareWorkerOptions } from "wrangler";
import { z } from "zod";

import { createTestAccount } from "./accounts.ts";
import { createWorkspaceViaApi } from "./collab-room-helpers.ts";
import { startService, type TestService } from "./service.ts";

let service: TestService | undefined;
afterEach(async () => {
  await service?.dispose();
  service = undefined;
});

async function openWorkspace(bindings: Record<string, string> = {}) {
  const started = await startService({ collabHost: true, bindings });
  service = started;
  const owner = await createTestAccount(await started.d1(), {
    name: "Alice",
    email: "alice@example.com",
  });
  const workspace = await createWorkspaceViaApi(started, owner.sessionToken, {
    name: "Payments",
    key: "PAY",
  });
  const call = (procedure: string, input: object) =>
    started.fetch(`${workspaceSyncRpcBasePath(workspace.id)}/${procedure}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${owner.sessionToken}`,
        "Content-Type": "application/json",
        "x-sigo-recovery-generation": "1",
        [WORKSPACE_SYNC_CONTRACT_HEADER]: String(WORKSPACE_SYNC_CONTRACT_VERSION),
      },
      body: JSON.stringify({ json: { ...input, recoveryGeneration: 1 } }),
    });
  const mutate = (mutationId: string, type: string, payload: unknown) =>
    call("mutate", { mutationId, type, payload });
  const readSeq = async () => {
    const response = await call("pull", { sinceSeq: 0 });
    expect(response.status).toBe(200);
    const body = z.object({ json: z.object({ seq: z.number() }) }).parse(await response.json());
    return body.json.seq;
  };
  return { mutate, readSeq };
}

it("fails a write whose row clients cannot read and keeps nothing of it", async () => {
  const { mutate, readSeq } = await openWorkspace();
  expect((await mutate("m1", "collab_test.create", { id: "t1", title: "Plan" })).status).toBe(200);
  const seq = await readSeq();
  expect((await mutate("m2", "collab_test.emit_unreadable", { id: "t2" })).status).toBe(500);
  expect(await readSeq()).toBe(seq);
});

it("does not check outgoing rows on deployed Services", async () => {
  const config = fileURLToPath(new URL("../wrangler.jsonc", import.meta.url).href);
  const flag = (environment?: string) =>
    unstable_getMiniflareWorkerOptions(config, environment).workerOptions.bindings?.[
      "SIGO_VERIFY_SYNC_CONTRACT"
    ];
  expect(flag()).toBe("1");
  expect(flag("production")).toBeUndefined();
  expect(flag("staging")).toBeUndefined();

  const { mutate } = await openWorkspace({ SIGO_VERIFY_SYNC_CONTRACT: "0" });
  expect((await mutate("m1", "collab_test.emit_unreadable", { id: "t1" })).status).toBe(200);
});
