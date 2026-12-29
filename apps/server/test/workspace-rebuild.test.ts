import "fake-indexeddb/auto";
import {
  COLLAB_CONTRACT_HEADER,
  COLLAB_CONTRACT_VERSION,
  collabRoomSyncPath,
  formatTaskDescriptionRoomId,
  markdownToYjsState,
} from "@sigo/collab/schema";
import {
  workspaceSyncRpcBasePath,
  WORKSPACE_SYNC_CONTRACT_HEADER,
  WORKSPACE_SYNC_CONTRACT_VERSION,
} from "@sigo/workspaces/contract";
import { afterEach, expect, test } from "vitest";
import { z } from "zod";

import { createTestAccount } from "./accounts.ts";
import { grantRpc } from "./grant-fixtures.ts";
import { startService, type TestService } from "./service.ts";
import { createWorkspace } from "./workspace-members-helpers.ts";

let service: TestService | undefined;
afterEach(async () => {
  await service?.dispose();
  service = undefined;
});

async function setup() {
  const svc = await startService();
  service = svc;
  const d1 = await svc.d1();
  const owner = await createTestAccount(d1);
  const id = String((await createWorkspace(svc, owner)).id);
  const rpc = async (operation: string, args?: unknown) =>
    JSON.parse(await grantRpc(d1, id, operation, { subject: JSON.stringify(args) })) as unknown;
  const create = async (task: string) => {
    const result = await svc.fetch(workspaceSyncRpcBasePath(id) + "/mutate", {
      method: "POST",
      headers: {
        Authorization: "Bearer " + owner.sessionToken,
        "Content-Type": "application/json",
        [WORKSPACE_SYNC_CONTRACT_HEADER]: String(WORKSPACE_SYNC_CONTRACT_VERSION),
        "x-sigo-recovery-generation": "1",
      },
      body: JSON.stringify({
        json: {
          recoveryGeneration: 1,
          mutationId: task,
          type: "tasks.create",
          payload: { id: task, title: task },
        },
      }),
    });
    expect(result.status).toBe(200);
  };
  return { id, svc, d1, rpc, owner, create };
}

async function prepare() {
  const { id, create, rpc, owner, svc } = await setup();
  await create("first");
  const response = await svc.fetch(collabRoomSyncPath(id, formatTaskDescriptionRoomId("first")), {
    method: "POST",
    headers: {
      [COLLAB_CONTRACT_HEADER]: String(COLLAB_CONTRACT_VERSION),
      Authorization: "Bearer " + owner.sessionToken,
      "Content-Type": "application/json",
      "x-sigo-recovery-generation": "1",
    },
    body: JSON.stringify({
      generation: 1,
      update: Buffer.from(markdownToYjsState("Original description")).toString("base64"),
    }),
  });
  expect(response.status).toBe(200);
  const point = z.looseObject({ rooms: z.array(z.unknown()) }).parse(await rpc("capture"));
  await create("later");
  const command = {
    type: "freeze",
    bindingId: id,
    recoveryGeneration: 1,
    operationId: crypto.randomUUID(),
  };
  await rpc("recovery", command);
  const frozen = await rpc("recovery", command);
  expect(frozen).toMatchObject({ phase: "frozen" });
  return { rpc, point, frozen };
}

test("rebuilds an isolated candidate from one point excluding later Tasks", async () => {
  const { rpc, point, frozen } = await prepare();
  const result = await rpc("rebuild", { point, frozen });
  expect(result).toMatchObject({
    recoveryGeneration: 2,
    tasks: 1,
    rooms: 1,
    digest: "a".repeat(64),
  });
  expect(await rpc("recovery", { type: "status" })).toEqual(frozen);
});

test("rejects damaged rows or missing history and keeps the original frozen", async () => {
  const { rpc, point, frozen } = await prepare();
  await expect(rpc("rebuild", { point: { ...point, rooms: [] }, frozen })).rejects.toThrow(
    "Missing recovery room",
  );
  for (const [fault, message] of [
    ["migration", "Unreviewed recovery migration"],
    ["body", "Missing recovery page"],
    ["number", "Invalid Task number"],
    ["tree", "Invalid recovery tree"],
    ["history", "Missing recovery file"],
  ]) {
    await expect(rpc("rebuild", { point, frozen, fault })).rejects.toThrow(message);
  }
  expect(await rpc("recovery", { type: "status" })).toEqual(frozen);
});
