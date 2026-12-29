import { createHash, generateKeyPairSync, sign } from "node:crypto";

import {
  COLLAB_CONTRACT_HEADER,
  COLLAB_CONTRACT_VERSION,
  collabRoomSyncPath,
  formatTaskDescriptionRoomId,
  markdownToYjsState,
  workspaceAttachmentUploadPath,
  workspaceAttachmentR2Key,
  workspaceAttachmentUploadResponseSchema,
} from "@sigo/collab/schema";
import {
  createTaskOptimistically,
  deleteTaskOptimistically,
  tasksCollectionDescriptor,
} from "@sigo/tasks/client";
import { openWorkspaceSyncSession } from "@sigo/workspaces/client";
import {
  workspaceSyncRpcBasePath,
  WORKSPACE_SYNC_CONTRACT_HEADER,
} from "@sigo/workspaces/contract";
import { expect, it } from "vitest";
import { z } from "zod";

import { createTestAccount } from "./accounts.ts";
import { grantRpc } from "./grant-fixtures.ts";
import { startService } from "./service.ts";
import { createWorkspace } from "./workspace-members-helpers.ts";
import { createMiniflareConnector, createMiniflareFetch } from "./workspace-tasks-helpers.ts";
import { addWorkspaceMember } from "./workspaces.ts";

async function setup() {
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

it("reselects an earlier signed point without opening a failed branch or reusing its generation", async () => {
  const { svc, worker, bucket, root, input, advance, status, pointId, send } = await setup();
  try {
    const capture = async () => {
      await worker.scheduled();
      return z
        .object({ pointId: z.uuid() })
        .parse(await (await bucket.get(root + "status"))?.json()).pointId;
    };
    const middle = await capture();
    const latest = await capture();
    const choose = async (id: string, previous?: string) => {
      const op = crypto.randomUUID();
      const review = await status(id, op);
      const next = {
        ...input,
        operationId: op,
        pointId: id,
        pointDigest: review.pointDigest,
        grantHash: review.grantHash,
        bindingId: review.route.bindingId,
        recoveryGeneration: review.route.recoveryGeneration,
        diffDigest: review.diffDigest,
        ...(previous && { action: "reselect", supersedes: previous }),
      };
      await advance(next, "freeze");
      await advance(next, "seal");
      await advance(next, "preserve");
      const approved = { ...next, cutDigest: z.string().parse((await status(id, op)).cutDigest) };
      await advance(approved, "build");
      return approved;
    };
    const a = await choose(latest);
    const b = await choose(middle, a.operationId);
    expect((await send({ ...a, step: "switch" })).status).toBe(403);
    expect(await advance(b, "switch")).toMatchObject({ phase: "smoke", recoveryGeneration: 3 });
    const c = await choose(pointId, b.operationId);
    expect((await send({ ...b, step: "open" })).status).toBe(403);
    expect(await advance(c, "switch")).toMatchObject({ phase: "smoke", recoveryGeneration: 4 });
    expect(await advance(c, "open")).toMatchObject({ phase: "open", recoveryGeneration: 4 });
  } finally {
    await svc.dispose();
  }
});

it("requires independent approvals, preserves intervening edits and retires old branches", async () => {
  const {
    svc,
    approver,
    db,
    owner,
    workspaceId,
    worker,
    bucket,
    audit,
    keys,
    root,
    input,
    send,
    advance,
    twice,
    status,
  } = await setup();
  try {
    expect((await send(input, false)).status).toBe(403);
    expect((await send({ ...input, approver: "operator" })).status).toBe(403);
    expect((await send({ ...input, expiresAt: 1 })).status).toBe(403);
    expect((await send({ ...input, body: "never record this" })).status).toBe(403);
    const review = await status();
    expect(review).toMatchObject({
      grantHash: input.grantHash,
      pointDigest: input.pointDigest,
      route: { phase: "open" },
    });
    expect((await send(input)).status).toBe(403);
    input.diffDigest = review.diffDigest;
    expect((await twice("freeze")).phase).toBe("freezing");
    expect((await twice("seal")).phase).toBe("frozen");
    expect((await send({ ...input, step: "switch" })).status).toBe(403);
    const saved = z.uuid().parse((await twice("preserve")).preserved);
    expect((await send({ ...input, step: "build" })).status).toBe(403);
    Object.assign(input, { cutDigest: z.string().parse((await status()).cutDigest) });
    await twice("build");
    await db
      .prepare(
        "CREATE TRIGGER interrupt_switch BEFORE UPDATE ON workspace_routes WHEN NEW.phase='smoke' BEGIN SELECT RAISE(ABORT,'interrupted'); END",
      )
      .run();
    expect((await send({ ...input, step: "switch" })).status).toBe(403);
    await db.prepare("DROP TRIGGER interrupt_switch").run();
    expect((await twice("switch")).phase).toBe("smoke");
    await keys.delete("local/" + workspaceId + "/approver");
    expect((await send({ ...input, step: "open" })).status).toBe(403);
    await keys.put(
      "local/" + workspaceId + "/approver",
      JSON.stringify({
        role: "approver",
        publicKey: approver.publicKey.export({ format: "jwk" }).x,
      }),
    );
    expect((await send({ ...input, step: "open", diffDigest: "e".repeat(64) })).status).toBe(403);
    const opened = await twice("open");
    expect(opened.phase).toBe("open");
    const binding = opened.bindingId;
    const write = await svc.fetch(workspaceSyncRpcBasePath(workspaceId) + "/mutate", {
      method: "POST",
      headers: {
        Authorization: "Bearer " + owner.sessionToken,
        "Content-Type": "application/json",
        "x-sigo-recovery-generation": "2",
        [WORKSPACE_SYNC_CONTRACT_HEADER]: "6",
      },
      body: JSON.stringify({
        json: {
          recoveryGeneration: 2,
          mutationId: "later",
          type: "tasks.create",
          payload: { id: "later", title: "After switch" },
        },
      }),
    });
    expect(write.status).toBe(200);
    const manifest = async (id: string) =>
      z
        .object({ payload: z.string() })
        .parse(await (await bucket.get(root + id + "/manifest"))?.json()).payload;
    const undo = {
      ...input,
      operationId: crypto.randomUUID(),
      action: "undo",
      bindingId: binding,
      recoveryGeneration: 2,
      pointId: saved,
      pointDigest: createHash("sha256")
        .update(await manifest(saved))
        .digest("hex"),
      grantHash: z
        .object({ hash: z.string() })
        .parse(JSON.parse(await grantRpc(db, workspaceId, "evidence"))).hash,
    };
    Reflect.deleteProperty(undo, "cutDigest");
    undo.diffDigest = (await status(saved, undo.operationId)).diffDigest;
    await advance(undo, "freeze");
    await advance(undo, "seal");
    const cut = await advance(undo, "preserve");
    const protectedPoint = z.uuid().parse(cut.preserved);
    expect(JSON.parse(await manifest(protectedPoint))).toMatchObject({
      tables: expect.arrayContaining([{ name: "tasks", rows: 1 }]),
    });
    Object.assign(undo, {
      cutDigest: z.string().parse((await status(saved, undo.operationId)).cutDigest),
    });
    await advance(undo, "build");
    await advance(undo, "switch");
    const restored = await advance(undo, "open");
    expect(restored).toMatchObject({ phase: "open", recoveryGeneration: 3 });
    const approvedPoint = {
      pointId: protectedPoint,
      pointDigest: createHash("sha256")
        .update(await manifest(protectedPoint))
        .digest("hex"),
      environment: "local",
      workspaceId,
      incidentId: input.incidentId,
      operationId: crypto.randomUUID(),
      operator: "operator",
      approver: "approver",
      issuedAt: input.issuedAt,
      expiresAt: input.expiresAt,
      diffDigest: (await status(protectedPoint)).diffDigest,
      bindingId: restored.bindingId,
      recoveryGeneration: 3,
      grantHash: z
        .object({ hash: z.string() })
        .parse(JSON.parse(await grantRpc(db, workspaceId, "evidence"))).hash,
    };
    const view = { ...approvedPoint, action: "view", table: "tasks", offset: 0 };
    expect((await send(view, false)).status).toBe(403);
    expect(await (await send(view)).json()).toMatchObject({ rows: [{ title: "After switch" }] });
    const jobs = async () => (await audit.list({ prefix: "cleanup/" })).objects;
    expect(await jobs()).toHaveLength(2);
    const cleanup = async (days: number) =>
      worker.scheduled({ scheduledTime: new Date(Date.now() + days * 86400000), cron: "operator" });
    await cleanup(6);
    expect(await jobs()).toHaveLength(2);
    await cleanup(7);
    expect(await jobs()).toHaveLength(0);
    const log = await Promise.all(
      (await audit.list({ prefix: "events/" })).objects.map(async (o) =>
        (await audit.get(o.key))?.text(),
      ),
    );
    expect(log.join()).not.toContain("never record");
    expect(log.join()).toContain("denied");
    expect(log.join()).toContain("approved");
    expect(log.join()).toContain("disposed");
    expect(log.join()).not.toContain("After switch");
    const retry = {
      ...approvedPoint,
      action: "undo",
      step: "freeze",
      operationId: crypto.randomUUID(),
    };
    await advance(retry, "freeze");
    const deletion = await svc.fetch("/api/auth/delete-user", {
      method: "POST",
      headers: {
        Origin: "https://web.test",
        Authorization: "Bearer " + owner.sessionToken,
        "Content-Type": "application/json",
      },
      body: "{}",
    });
    expect(deletion.status).toBe(200);
    expect((await send({ ...retry, step: "seal" })).status).toBe(403);
    expect((await send(view)).status).toBe(403);
    await cleanup(89);
    expect((await audit.list({ prefix: "events/" })).objects.length).toBeGreaterThan(0);
    await cleanup(91);
    expect((await audit.list({ prefix: "events/" })).objects).toHaveLength(0);
  } finally {
    await svc.dispose();
  }
});

it("repairs one still-referenced missing file without switching and refuses erased points", async () => {
  const { svc, worker, bucket, root, input, send, status, workspaceId, owner } = await setup();
  try {
    const file = await svc.dispatchApi(workspaceAttachmentUploadPath(workspaceId), {
      method: "POST",
      headers: {
        Authorization: "Bearer " + owner.sessionToken,
        "Content-Type": "text/plain",
        "Content-Length": "4",
      },
      body: "test",
    });
    expect(file.status).toBe(201);
    const { id } = workspaceAttachmentUploadResponseSchema.parse(await file.json());
    const key = workspaceAttachmentR2Key(workspaceId, id);
    await worker.scheduled();
    const target = z
      .object({ pointId: z.uuid() })
      .parse(await (await bucket.get(root + "status"))?.json()).pointId;
    const review = await status(target);
    const { step, ...scope } = input;
    expect(step).toBe("freeze");
    const repair = {
      ...scope,
      action: "file",
      key,
      pointId: target,
      pointDigest: review.pointDigest,
      diffDigest: review.diffDigest,
    };
    const live = await svc.r2();
    await live.delete(key);
    expect((await send(repair, false)).status).toBe(403);
    expect((await send(repair)).status).toBe(200);
    expect(await (await live.get(key))?.text()).toBe("test");
    expect((await status(target)).route).toMatchObject({ phase: "open", recoveryGeneration: 1 });
    await live.put(key, "later");
    expect((await send(repair)).status).toBe(403);
    expect(await (await live.get(key))?.text()).toBe("later");
    await live.delete(key);
    const archive = await svc.miniflare.getR2Bucket("FILES", "workspace-backups");
    await archive.put("sealed/v1/local/" + workspaceId, "1");
    expect((await send(repair)).status).toBe(403);
    expect(await live.get(key)).toBeNull();
  } finally {
    await svc.dispose();
  }
});

it("restores deleted Tasks while a second Workspace continues syncing every operator step", async () => {
  const { svc, worker, bucket, root, owner, workspaceId, input, status, advance } = await setup();
  const connect = (id: string) =>
    openWorkspaceSyncSession({
      workspaceId: id,
      serviceOrigin: svc.origin.origin,
      getToken: () => owner.sessionToken,
      collections: [tasksCollectionDescriptor],
      connectWebSocket: createMiniflareConnector(svc),
      fetch: createMiniflareFetch(svc),
    });
  const target = connect(workspaceId);
  try {
    await target.ready;
    const task = createTaskOptimistically(target, { title: "Before damage" });
    await task.confirmed;
    await worker.scheduled();
    const point = z
      .object({ pointId: z.uuid() })
      .parse(await (await bucket.get(root + "status"))?.json()).pointId;
    expect(point).toBeTruthy();
    await deleteTaskOptimistically(target, { id: task.id });
    expect(target.getCollection(tasksCollectionDescriptor).list()).toHaveLength(0);
    target.close();
    const controlId = String((await createWorkspace(svc, owner, "CTL")).id);
    const writer = connect(controlId);
    const reader = connect(controlId);
    try {
      await Promise.all([writer.ready, reader.ready]);
      const review = await status(point);
      const intent = {
        ...input,
        pointId: point,
        pointDigest: review.pointDigest,
        grantHash: review.grantHash,
        diffDigest: review.diffDigest,
      };
      const steps = ["freeze", "seal", "preserve", "build", "switch", "open"];
      for (const step of steps) {
        if (step === "build")
          Object.assign(intent, { cutDigest: z.string().parse((await status(point)).cutDigest) });
        const control = createTaskOptimistically(writer, { title: step });
        await Promise.all([advance(intent, step), control.confirmed]);
        await expect
          .poll(() => reader.getCollection(tasksCollectionDescriptor).get(control.id)?.title)
          .toBe(step);
      }
      expect(reader.getCollection(tasksCollectionDescriptor).list()).toHaveLength(steps.length);
      expect(reader.getRecoveryGeneration?.()).toBe(1);
    } finally {
      writer.close();
      reader.close();
    }
    const recovered = connect(workspaceId);
    try {
      await recovered.ready;
      expect(recovered.getCollection(tasksCollectionDescriptor).get(task.id)).toMatchObject({
        title: "Before damage",
      });
      expect(recovered.getRecoveryGeneration?.()).toBe(2);
    } finally {
      recovered.close();
    }
  } finally {
    target.close();
    await svc.dispose();
  }
});

it("repairs a hidden Workspace without moving its deadline or restoring it for the Owner", async () => {
  const { svc, owner, workspaceId, input, advance, status } = await setup();
  try {
    const path = "/v1/workspaces/" + workspaceId;
    const headers = {
      Origin: "https://web.test",
      Authorization: "Bearer " + owner.sessionToken,
      "Content-Type": "application/json",
    };
    const deleted = await svc.fetch(path, {
      method: "DELETE",
      headers,
      body: JSON.stringify({ version: 1 }),
    });
    expect(deleted.status).toBe(200);
    const before = await deleted.json();
    const review = await status();
    Object.assign(input, { grantHash: review.grantHash, diffDigest: review.diffDigest });
    for (const step of ["freeze", "seal", "preserve"]) await advance(input, step);
    Object.assign(input, { cutDigest: z.string().parse((await status()).cutDigest) });
    for (const step of ["build", "switch", "open"]) await advance(input, step);
    expect((await svc.fetch(path, { headers })).status).toBe(404);
    expect(await (await svc.fetch("/v1/workspaces/deleted", { headers })).json()).toEqual([before]);
    expect(
      (
        await svc.fetch(path + "/restore", {
          method: "POST",
          headers: { ...headers, "x-sigo-recovery-generation": "2" },
        })
      ).status,
    ).toBe(200);
  } finally {
    await svc.dispose();
  }
});

it("preserves the frozen source at the verified Account erasure revision", async () => {
  const { svc, db, workspaceId, worker, bucket, root, input, status, advance } = await setup();
  try {
    const member = await createTestAccount(db);
    await addWorkspaceMember(db, workspaceId, member, { role: "guest" });
    expect(
      (
        await svc.fetch("/api/auth/delete-user", {
          method: "POST",
          headers: {
            Origin: "https://web.test",
            Authorization: "Bearer " + member.sessionToken,
            "Content-Type": "application/json",
          },
          body: "{}",
        })
      ).status,
    ).toBe(200);
    await worker.scheduled();
    const { pointId } = z
      .object({ pointId: z.uuid() })
      .parse(await (await bucket.get(root + "status"))?.json());
    const review = await status(pointId);
    Object.assign(input, {
      pointId,
      pointDigest: review.pointDigest,
      grantHash: review.grantHash,
      diffDigest: review.diffDigest,
    });
    for (const step of ["freeze", "seal"]) await advance(input, step);
    const saved = await advance(input, "preserve");
    const { payload } = z
      .object({ payload: z.string() })
      .parse(await (await bucket.get(root + saved.preserved + "/manifest"))?.json());
    expect(JSON.parse(payload)).toMatchObject({ redactedThrough: expect.any(Number) });
    expect(payload).not.toContain(member.accountId);
  } finally {
    await svc.dispose();
  }
});

it("requires independent review to resume an interrupted upgrade of existing Workspace grants", async () => {
  const { svc, db, owner, input, keys, send } = await setup();
  try {
    const id = crypto.randomUUID();
    for (const role of ["operator", "approver"]) {
      const key = await keys.get("local/" + input.workspaceId + "/" + role);
      if (!key) throw new Error("Missing key");
      await keys.put("local/" + id + "/" + role, await key.text());
    }
    await db
      .prepare(
        "INSERT INTO workspaces (id, owner_account_id,name,key,color,version,created_at,updated_at) VALUES(?,?,'Existing','OLD','tile-1',1,1,1)",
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
    const { grantDigest } = z
      .strictObject({ grantDigest: z.string() })
      .parse(await proposal.json());
    const action = { ...request, approver, action: "baseline", grantDigest };
    expect((await send(action, false)).status).toBe(403);
    await db.prepare("UPDATE workspaces SET roster_version=2 WHERE id=?").bind(id).run();
    expect((await send(action)).status).toBe(403);
    expect(await grantRpc(db, id, "current")).toBe("false");
    await db.prepare("UPDATE workspaces SET roster_version=1 WHERE id=?").bind(id).run();
    await grantRpc(db, id, "baseline", { subject: grantDigest });
    expect((await send(action)).status).toBe(200);
    expect((await send(action)).status).toBe(200);
    expect(await grantRpc(db, id, "current")).toBe("true");
    expect(JSON.parse(await grantRpc(db, id, "evidence"))).toMatchObject({
      sequence: 2,
      operation: "baseline",
    });
  } finally {
    await svc.dispose();
  }
});

it("requires separate loss approval and cannot undo a switch after source room erasure", async () => {
  const { svc, db, workspaceId, owner, worker, bucket, root, status, input, advance, send } =
    await setup();
  try {
    const roomId = formatTaskDescriptionRoomId("example");
    const headers = {
      Authorization: "Bearer " + owner.sessionToken,
      "Content-Type": "application/json",
      "x-sigo-recovery-generation": "1",
    };
    expect(
      (
        await svc.fetch(workspaceSyncRpcBasePath(workspaceId) + "/mutate", {
          method: "POST",
          headers: { ...headers, [WORKSPACE_SYNC_CONTRACT_HEADER]: "6" },
          body: JSON.stringify({
            json: {
              recoveryGeneration: 1,
              mutationId: "example",
              type: "tasks.create",
              payload: { id: "example", title: "Example" },
            },
          }),
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await svc.fetch(collabRoomSyncPath(workspaceId, roomId), {
          method: "POST",
          headers: { ...headers, [COLLAB_CONTRACT_HEADER]: String(COLLAB_CONTRACT_VERSION) },
          body: JSON.stringify({
            generation: 1,
            update: Buffer.from(markdownToYjsState("original")).toString("base64"),
          }),
        })
      ).status,
    ).toBe(200);
    await worker.scheduled();
    const { pointId } = z
      .object({ pointId: z.uuid() })
      .parse(await (await bucket.get(root + "status"))?.json());
    await grantRpc(db, workspaceId, "eraseRoom", { subject: roomId });
    const review = await status(pointId);
    Object.assign(input, {
      pointId,
      pointDigest: review.pointDigest,
      grantHash: review.grantHash,
      diffDigest: review.diffDigest,
    });
    for (const step of ["freeze", "seal"]) await advance(input, step);
    const preserved = await send({ ...input, step: "preserve" });
    expect(preserved.status).toBe(200);
    expect(await preserved.json()).toMatchObject({
      sourceLoss: "missing-room",
      undoAvailable: false,
    });
    Object.assign(input, { cutDigest: z.string().parse((await status(pointId)).cutDigest) });
    expect((await send({ ...input, step: "build" })).status).toBe(403);
    Object.assign(input, { acceptSourceLoss: true });
    for (const step of ["build", "switch"]) await advance(input, step);
    const next = await advance(input, "open");
    expect(next.recoveryGeneration).toBe(2);
    const after = await status(pointId);
    expect(
      (
        await send({
          ...input,
          operationId: crypto.randomUUID(),
          action: "undo",
          step: "freeze",
          grantHash: after.grantHash,
          diffDigest: after.diffDigest,
          bindingId: next.bindingId,
          recoveryGeneration: 2,
        })
      ).status,
    ).toBe(403);
  } finally {
    await svc.dispose();
  }
});
