import "fake-indexeddb/auto";
import {
  COLLAB_CONTRACT_HEADER,
  COLLAB_CONTRACT_VERSION,
  collabRoomSyncPath,
  formatTaskDescriptionRoomId,
  formatDocumentBodyRoomId,
  markdownToYjsState,
  yjsStateToMarkdown,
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
import { createWorkspace, headers } from "./workspace-members-helpers.ts";
import { addWorkspaceMember } from "./workspaces.ts";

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
  const create = async (task: string, accountId?: string, generation = 1) => {
    const result = await svc.fetch(workspaceSyncRpcBasePath(id) + "/mutate", {
      method: "POST",
      headers: {
        Authorization: "Bearer " + owner.sessionToken,
        "Content-Type": "application/json",
        [WORKSPACE_SYNC_CONTRACT_HEADER]: String(WORKSPACE_SYNC_CONTRACT_VERSION),
        "x-sigo-recovery-generation": String(generation),
      },
      body: JSON.stringify({
        json: {
          recoveryGeneration: generation,
          mutationId: task,
          type: "tasks.create",
          payload: {
            id: task,
            title: task,
            ...(accountId && { assignee: { kind: "member", accountId } }),
          },
        },
      }),
    });
    requireSuccess(result);
  };
  return { id, svc, d1, rpc, owner, create };
}

function requireSuccess(response: Response) {
  if (response.status !== 200)
    throw new Error("Recovery fixture request failed with status " + response.status);
}

async function prepare(repair = false) {
  const { id, create, rpc, owner, svc, d1 } = await setup();
  const member = repair ? await createTestAccount(d1) : null;
  if (member) await addWorkspaceMember(d1, id, member);
  await create("first", member?.accountId);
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
  const documentId = crypto.randomUUID();
  if (member) {
    const result = await svc.fetch(workspaceSyncRpcBasePath(id) + "/mutate", {
      method: "POST",
      headers: {
        ...headers(owner.sessionToken),
        [WORKSPACE_SYNC_CONTRACT_HEADER]: String(WORKSPACE_SYNC_CONTRACT_VERSION),
        "x-sigo-recovery-generation": "1",
      },
      body: JSON.stringify({
        json: {
          recoveryGeneration: 1,
          mutationId: documentId,
          type: "documents.create",
          payload: { id: documentId, title: "Plan" },
        },
      }),
    });
    requireSuccess(result);
    const body = await svc.fetch(collabRoomSyncPath(id, formatDocumentBodyRoomId(documentId)), {
      method: "POST",
      headers: {
        ...headers(owner.sessionToken),
        [COLLAB_CONTRACT_HEADER]: String(COLLAB_CONTRACT_VERSION),
        "x-sigo-recovery-generation": "1",
      },
      body: JSON.stringify({
        generation: 1,
        update: Buffer.from(markdownToYjsState("Needle in the recovered text")).toString("base64"),
      }),
    });
    requireSuccess(body);
  }
  const point = z.looseObject({ rooms: z.array(z.unknown()) }).parse(await rpc("capture"));
  await create("later");
  const command = {
    type: "freeze",
    bindingId: id,
    recoveryGeneration: 1,
    operationId: crypto.randomUUID(),
  };
  let grantHash;
  if (member) {
    const response = await svc.fetch(
      "/v1/workspaces/" + id + "/members/" + member.accountId + "/role",
      {
        method: "PUT",
        headers: headers(owner.sessionToken),
        body: JSON.stringify({ role: "guest" }),
      },
    );
    requireSuccess(response);
    const current = z.object({ hash: z.string() }).parse(await rpc("evidence"));
    grantHash = z.object({ grantHash: z.string() }).parse(
      await rpc("repair", {
        ...command,
        grantHash: current.hash,
        pointGrantHash: point["grantHash"],
        registry: point["registry"],
        pointGrants: point["grants"],
        digest: "a".repeat(64),
      }),
    ).grantHash;
  } else await rpc("recovery", command);
  const frozen = await rpc("recovery", command);
  expect(frozen).toMatchObject({ phase: "frozen" });
  return { rpc, point, frozen, id, owner, svc, command, grantHash, create, documentId };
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

test("installs current grants, clears a demoted assignee and keeps original links after switching", async () => {
  const { rpc, point, frozen, command, grantHash, id, owner, svc, create, documentId } =
    await prepare(true);
  const { bindingId } = z
    .object({ bindingId: z.string() })
    .parse(await rpc("rebuild", { point, frozen }));
  expect(await rpc("install", { ...command, grantHash, digest: "a".repeat(64) })).toMatchObject({
    grantHash,
  });
  expect(
    await rpc("recovery", { ...command, type: "switch", expiresAt: Date.now() + 60000 }),
  ).toMatchObject({
    phase: "smoke",
    bindingId,
  });
  expect(
    await rpc("recovery", {
      ...command,
      type: "open",
      expiresAt: Date.now() + 60000,
      bindingId,
      recoveryGeneration: 2,
    }),
  ).toMatchObject({ phase: "open" });
  const auth = { ...headers(owner.sessionToken), "x-sigo-recovery-generation": "2" };
  const snapshot = async () => {
    const pull = await svc.fetch(workspaceSyncRpcBasePath(id) + "/pull", {
      method: "POST",
      headers: {
        ...auth,
        [WORKSPACE_SYNC_CONTRACT_HEADER]: String(WORKSPACE_SYNC_CONTRACT_VERSION),
      },
      body: JSON.stringify({ json: { sinceSeq: 0, recoveryGeneration: 2 } }),
    });
    expect(pull.status).toBe(200);
    const { json } = z
      .object({
        json: z.object({
          collections: z.array(z.object({ collection: z.string(), items: z.array(z.unknown()) })),
        }),
      })
      .parse(await pull.json());
    return json.collections.find((row) => row.collection === "tasks")?.items;
  };
  expect(await snapshot()).toMatchObject([
    { id: "first", number: 1, assignee: null, descriptionMarkdown: "Original description" },
  ]);
  const reopened = await svc.fetch(collabRoomSyncPath(id, formatTaskDescriptionRoomId("first")), {
    method: "POST",
    headers: { ...auth, [COLLAB_CONTRACT_HEADER]: String(COLLAB_CONTRACT_VERSION) },
    body: JSON.stringify({ generation: 1 }),
  });
  expect(reopened.status).toBe(200);
  const { update } = z.object({ update: z.string() }).parse(await reopened.json());
  expect(yjsStateToMarkdown(Buffer.from(update, "base64"))).toBe("Original description");
  const search = await svc.fetch(workspaceSyncRpcBasePath(id) + "/query", {
    method: "POST",
    headers: { ...auth, [WORKSPACE_SYNC_CONTRACT_HEADER]: String(WORKSPACE_SYNC_CONTRACT_VERSION) },
    body: JSON.stringify({
      json: {
        type: "documents.search",
        payload: { query: "Needle", limit: 5 },
        recoveryGeneration: 2,
      },
    }),
  });
  expect(await search.json()).toMatchObject({ json: { result: { hits: [{ documentId }] } } });
  await create("next", undefined, 2);
  expect(await snapshot()).toEqual(
    expect.arrayContaining([expect.objectContaining({ id: "next", number: 1025 })]),
  );
});
