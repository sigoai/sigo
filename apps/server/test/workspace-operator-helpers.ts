import { createHash, generateKeyPairSync, sign } from "node:crypto";

import { expect } from "vitest";
import { z } from "zod";

import { createTestAccount } from "./accounts.ts";
import { grantRpc } from "./grant-fixtures.ts";
import { startService } from "./service.ts";
import { createWorkspace } from "./workspace-members-helpers.ts";

export async function setup() {
  const operator = generateKeyPairSync("ed25519");
  const approver = generateKeyPairSync("ed25519");
  const svc = await startService({ workspaceBackups: true });
  try {
    const db = await svc.d1();
    const owner = await createTestAccount(db);
    const workspaceId = String((await createWorkspace(svc, owner)).id);
    await grantRpc(db, workspaceId, "recovery", { subject: JSON.stringify({ type: "status" }) });
    const worker = await svc.miniflare.getWorker("workspace-backups");
    const bucket = await svc.miniflare.getR2Bucket("POINTS", "workspace-backups");
    const audit = await svc.miniflare.getR2Bucket("AUDIT", "workspace-backups");
    const keys = await svc.miniflare.getR2Bucket("OPERATORS", "workspace-backups");
    for (const [role, key] of [
      ["operator", operator],
      ["approver", approver],
    ] as const) {
      await keys.put(
        "local/" + workspaceId + "/" + role,
        JSON.stringify({ role, publicKey: key.publicKey.export({ format: "jwk" }).x }),
      );
    }
    const root = "v1/local/" + workspaceId + "/";
    const { pointId } = z
      .object({ pointId: z.uuid() })
      .parse(await (await bucket.get(root + "status"))?.json());
    const { payload } = z
      .object({ payload: z.string() })
      .parse(await (await bucket.get(root + pointId + "/manifest"))?.json());
    const input = {
      environment: "local",
      workspaceId,
      incidentId: crypto.randomUUID(),
      operationId: crypto.randomUUID(),
      pointId,
      pointDigest: createHash("sha256").update(payload).digest("hex"),
      diffDigest: "d".repeat(64),
      bindingId: workspaceId,
      recoveryGeneration: 1,
      grantHash: z.object({ grantHash: z.string() }).parse(JSON.parse(payload)).grantHash,
      action: "switch",
      step: "freeze",
      issuedAt: Date.now(),
      expiresAt: Date.now() + 300000,
      operator: "operator",
      approver: "approver",
    };
    const send = async (data: unknown, cosign = true) => {
      const statement = JSON.stringify(data);
      return worker.fetch("https://operator.internal/operate", {
        method: "POST",
        body: JSON.stringify({
          statement,
          signature: sign(null, Buffer.from(statement), operator.privateKey).toString("base64"),
          ...(cosign && {
            approval: sign(null, Buffer.from(statement), approver.privateKey).toString("base64"),
          }),
        }),
      });
    };
    const advance = async (intent: typeof input & { cutDigest?: string }, step: string) => {
      const response = await send({ ...intent, step });
      expect(response.status).toBe(200);
      return z
        .object({
          phase: z.string(),
          bindingId: z.string(),
          recoveryGeneration: z.number(),
          preserved: z.string().optional(),
        })
        .parse(await response.json());
    };
    const twice = async (step: string) => {
      const first = await advance(input, step);
      expect(await advance(input, step)).toEqual(first);
      return first;
    };
    const status = async (target = pointId, op: string = input.operationId) => {
      const response = await send(
        {
          action: "status",
          environment: "local",
          workspaceId,
          incidentId: input.incidentId,
          operationId: op,
          operator: "operator",
          issuedAt: input.issuedAt,
          expiresAt: input.expiresAt,
          pointId: target,
        },
        false,
      );
      return z
        .object({
          grantHash: z.string(),
          pointDigest: z.string(),
          diffDigest: z.string(),
          cutDigest: z.string().optional(),
          route: z.object({
            phase: z.string(),
            bindingId: z.string(),
            recoveryGeneration: z.number(),
          }),
        })
        .parse(await response.json());
    };
    return {
      svc,
      operator,
      approver,
      db,
      owner,
      workspaceId,
      worker,
      bucket,
      audit,
      keys,
      root,
      pointId,
      input,
      send,
      advance,
      twice,
      status,
    };
  } catch (error) {
    await svc.dispose();
    throw error;
  }
}

export async function existingWorkspace({
  db,
  owner,
  input,
  keys,
  send,
}: Awaited<ReturnType<typeof setup>>) {
  const id = crypto.randomUUID();
  for (const role of ["operator", "approver"]) {
    const key = await keys.get("local/" + input.workspaceId + "/" + role);
    if (!key) throw new Error("Missing key");
    await keys.put("local/" + id + "/" + role, await key.text());
  }
  await db
    .prepare(
      "INSERT INTO workspaces (id, owner_account_id,name,key,address,color,version,created_at,updated_at) VALUES(?,?,'Existing','OLD','existing','tile-1',1,1,1)",
    )
    .bind(id, owner.accountId)
    .run();
  await db
    .prepare(
      "INSERT INTO workspace_memberships (workspace_id,account_id,role,joined_at,via) VALUES(?,?,'owner',1,'created')",
    )
    .bind(id, owner.accountId)
    .run();
  const { incidentId, operationId, operator, approver, environment, issuedAt, expiresAt } = input;
  const request = {
    environment,
    incidentId,
    operationId,
    operator,
    workspaceId: id,
    issuedAt,
    expiresAt,
  };
  const proposal = await send({ ...request, action: "proposal" }, false);
  expect(proposal.status).toBe(200);
  const { grantDigest } = z.strictObject({ grantDigest: z.string() }).parse(await proposal.json());
  return { id, request, grantDigest, approver };
}
