import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import {
  collabRoomPath,
  formatTaskDescriptionRoomId,
  workspaceAttachmentUploadPath,
} from "@sigo/collab/schema";
import { workspaceSyncPath, WORKSPACE_SYNC_PROTOCOL } from "@sigo/workspaces/contract";
import {
  workspaceSyncRpcBasePath,
  WORKSPACE_SYNC_CONTRACT_HEADER,
  WORKSPACE_SYNC_CONTRACT_VERSION,
} from "@sigo/workspaces/contract";
import { afterEach, expect, test } from "vitest";
import { z } from "zod";

import { writeRecoveryNotice } from "../src/workspace-recovery-notice.ts";
import { createTestAccount } from "./accounts.ts";
import { certifyBaseline, grantRpc } from "./grant-fixtures.ts";
import { startService, type TestService } from "./service.ts";
import { createWorkspace } from "./workspace-members-helpers.ts";

let service: TestService | undefined;
afterEach(async () => {
  await service?.dispose();
  service = undefined;
});

test("freezing drains a pinned writer, isolates one Workspace and refuses an empty candidate", async () => {
  service = await startService();
  const d1 = await service.d1();
  const owner = await createTestAccount(d1);
  const id = String((await createWorkspace(service, owner)).id);
  const control = String((await createWorkspace(service, owner, "CTL")).id);
  const call = async (workspace: string, command: unknown) =>
    JSON.parse(
      await grantRpc(d1, workspace, "recovery", { subject: JSON.stringify(command) }),
    ) as unknown;
  const run = (command: unknown) => call(id, command);
  const op = { operationId: crypto.randomUUID(), recoveryGeneration: 1, bindingId: id };
  const admit = { type: "admit", bindingId: id, ticket: crypto.randomUUID() };
  expect(await grantRpc(d1, id, "rooms")).toBe("[]");
  const writer = await run(admit);
  expect(writer).toMatchObject({ bindingId: id, recoveryGeneration: 1 });
  const freeze = { type: "freeze", ...op };
  expect(await run(freeze)).toMatchObject({ phase: "freezing" });
  expect(await run(admit)).toBeNull();
  await expect(grantRpc(d1, id, "rooms")).rejects.toThrow("isolated");
  expect(
    await call(control, { type: "admit", bindingId: control, ticket: crypto.randomUUID() }),
  ).toMatchObject({
    bindingId: control,
  });
  await run({ type: "release", ticket: (writer as { ticket: string }).ticket });
  expect(await run(freeze)).toMatchObject({ phase: "frozen" });
  const swap = { type: "switch", expiresAt: Date.now() + 60000, ...op };
  expect(await run(swap)).toBeNull();
  expect(await run({ type: "status" })).toMatchObject({ phase: "frozen" });
  expect(await run(admit)).toBeNull();
  await d1
    .prepare(
      "UPDATE workspace_routes SET phase='open',binding_id=?,recovery_generation=1 WHERE workspace_id=?",
    )
    .bind(id, id)
    .run();
  expect(await run(admit)).toBeNull();
});

test("freeze closes a live sync socket and rejects uploads before storing bytes", async () => {
  const svc = await startService();
  service = svc;
  const d1 = await svc.d1();
  const owner = await createTestAccount(d1);
  const id = String((await createWorkspace(svc, owner)).id);
  const { webSocket } = await svc.dispatchApi(workspaceSyncPath(id) + "?recoveryGeneration=1", {
    headers: {
      Upgrade: "websocket",
      "Sec-WebSocket-Protocol": WORKSPACE_SYNC_PROTOCOL + ", " + owner.sessionToken,
    },
  });
  if (!webSocket) throw new Error("Missing socket");
  webSocket.accept();
  const closed = new Promise<number>((resolve) =>
    webSocket.addEventListener("close", (e) => resolve(e.code)),
  );
  const auth = { Authorization: "Bearer " + owner.sessionToken };
  const upload = (generation: string) =>
    svc.dispatchApi(workspaceAttachmentUploadPath(id), {
      method: "POST",
      headers: {
        ...auth,
        "Content-Type": "text/plain",
        "Content-Length": "4",
        "x-sigo-recovery-generation": generation,
      },
      body: "test",
    });
  expect((await upload("2")).status).toBe(409);
  const freeze = {
    type: "freeze",
    operationId: crypto.randomUUID(),
    bindingId: id,
    recoveryGeneration: 1,
  };
  const run = () => grantRpc(d1, id, "recovery", { subject: JSON.stringify(freeze) });
  await run();
  await run();
  expect((await upload("1")).status).toBe(503);
  await expect(closed).resolves.toBe(1013);
  const status = await svc.fetch("/v1/workspaces/" + id + "/recovery", { headers: auth });
  expect(await status.json()).toEqual({ version: 1, phase: "frozen", recoveryGeneration: 1 });
});

test("the replacement branch skips every Task number reserved before the switch", async () => {
  const svc = await startService();
  service = svc;
  const d1 = await svc.d1();
  const owner = await createTestAccount(d1);
  const id = String((await createWorkspace(svc, owner)).id);
  const run = async (command: unknown) =>
    JSON.parse(await grantRpc(d1, id, "recovery", { subject: JSON.stringify(command) })) as unknown;
  const result = await svc.fetch(workspaceSyncRpcBasePath(id) + "/mutate", {
    method: "POST",
    headers: {
      Authorization: "Bearer " + owner.sessionToken,
      "Content-Type": "application/json",
      [WORKSPACE_SYNC_CONTRACT_HEADER]: "6",
      "x-sigo-recovery-generation": "1",
    },
    body: JSON.stringify({
      json: {
        recoveryGeneration: 1,
        mutationId: "m1",
        type: "tasks.create",
        payload: { id: "task", title: "One" },
      },
    }),
  });
  expect(result.status).toBe(200);
  expect(await result.json()).toMatchObject({ json: { recoveryGeneration: 1 } });
  const pull = (version: number, generation?: number) =>
    svc.fetch(workspaceSyncRpcBasePath(id) + "/pull", {
      method: "POST",
      headers: {
        Authorization: "Bearer " + owner.sessionToken,
        "Content-Type": "application/json",
        [WORKSPACE_SYNC_CONTRACT_HEADER]: String(version),
        ...(generation && { "x-sigo-recovery-generation": String(generation) }),
      },
      body: JSON.stringify({ json: { sinceSeq: 0, recoveryGeneration: generation } }),
    });
  for (const version of [4, 5]) expect((await pull(version)).status).toBe(200);
  const rpc = async (operation: string, data?: unknown) =>
    JSON.parse(await grantRpc(d1, id, operation, { subject: JSON.stringify(data) })) as unknown;
  const point = z
    .looseObject({ grantHash: z.string(), grants: z.unknown() })
    .parse(await rpc("capture"));
  const roomPath = collabRoomPath(id, formatTaskDescriptionRoomId("task"));
  const connect = (query = "") =>
    svc.dispatchApi(roomPath + query, {
      headers: { Upgrade: "websocket", Authorization: "Bearer " + owner.sessionToken },
    });
  const { webSocket } = await connect();
  if (!webSocket) throw new Error("Missing room socket");
  webSocket.accept();
  const roomClosed = new Promise<number>((resolve) =>
    webSocket.addEventListener("close", (event) => resolve(event.code)),
  );
  const op = { operationId: crypto.randomUUID(), bindingId: id, recoveryGeneration: 1 };
  const digest = "a".repeat(64);
  const { grantHash } = z.object({ grantHash: z.string() }).parse(
    await rpc("repair", {
      ...op,
      grantHash: point.grantHash,
      pointGrantHash: point.grantHash,
      pointGrants: point.grants,
      digest,
    }),
  );
  const frozen = await run({ ...op, type: "freeze" });
  await rpc("rebuild", { point, frozen });
  await rpc("install", { ...op, grantHash, digest });
  await expect(roomClosed).resolves.toBe(1013);
  const candidate = z
    .object({ bindingId: z.string(), taskNumberLimit: z.int().positive() })
    .parse(await run({ ...op, type: "candidate" }));
  await run({ ...op, type: "switch", expiresAt: Date.now() + 60000 });
  const actual = await run({ type: "status" });
  expect(actual).toMatchObject({
    phase: "smoke",
    recoveryGeneration: 2,
    operationId: op.operationId,
  });
  expect(await run({ ...op, type: "switch", expiresAt: Date.now() + 60000 })).toEqual(actual);
  const switched = { ...op, bindingId: candidate.bindingId, recoveryGeneration: 2 };
  await run({ ...switched, type: "open", expiresAt: Date.now() + 60000 });
  expect((await connect()).status).toBe(426);
  expect((await connect("?collabContract=2&recoveryGeneration=1")).status).toBe(409);
  expect((await connect("?collabContract=1&recoveryGeneration=2")).status).toBe(426);
  expect((await connect("?collabContract=2")).status).toBe(426);
  for (const version of [4, 5]) {
    const refused = await pull(version, 2);
    expect(refused.status).toBe(426);
    expect(await refused.json()).toEqual({
      type: "upgrade_required",
      requiredVersion: WORKSPACE_SYNC_CONTRACT_VERSION,
    });
  }
  expect((await pull(6, 1)).status).toBe(409);
  const next = await run({ type: "reserve", bindingId: switched.bindingId, minimum: 0 });
  expect(next).toMatchObject({ floor: candidate.taskNumberLimit });
  const minimum = candidate.taskNumberLimit + 1;
  const resumed = await run({ type: "reserve", bindingId: switched.bindingId, minimum });
  expect(resumed).toMatchObject({
    floor: minimum,
    taskNumberLimit: z.object({ taskNumberLimit: z.int().positive() }).parse(next).taskNumberLimit,
  });
  expect(await run({ type: "reserve", bindingId: id, minimum: 0 })).toBeNull();
  expect(await run({ ...op, type: "freeze" })).toBeNull();
  const nextAttempt = { ...switched, operationId: crypto.randomUUID() };
  await run({ ...nextAttempt, type: "freeze" });
  await run({ ...nextAttempt, type: "freeze" });
  expect(await run({ ...nextAttempt, type: "switch", expiresAt: Date.now() + 60000 })).toBeNull();
});

test("a frozen Workspace rejects grant changes while a control Workspace can change", async () => {
  const svc = await startService();
  service = svc;
  const d1 = await svc.d1();
  const owner = await createTestAccount(d1);
  const id = String((await createWorkspace(svc, owner)).id);
  const ctrl = String((await createWorkspace(svc, owner, "CTL")).id);
  await grantRpc(d1, id, "recovery", {
    subject: JSON.stringify({
      type: "freeze",
      operationId: crypto.randomUUID(),
      bindingId: id,
      recoveryGeneration: 1,
    }),
  });
  const rename = (target: string) =>
    svc.fetch("/v1/workspaces/" + target, {
      method: "PUT",
      headers: {
        Authorization: "Bearer " + owner.sessionToken,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ name: "New", version: 1 }),
    });
  expect((await rename(ctrl)).status).toBe(200);
  expect((await rename(id)).status).toBe(404);
});

test("a restart reclaims a lost admission reply only after confirming the writer is gone", async () => {
  const persistRoot = mkdtempSync(join(tmpdir(), "sigo-freeze-"));
  try {
    let svc = await startService({ persistRoot });
    let d1 = await svc.d1();
    let id = "";
    const call = async (command: unknown) =>
      JSON.parse(
        await grantRpc(d1, id, "recovery", { subject: JSON.stringify(command) }),
      ) as unknown;
    const operationId = crypto.randomUUID();
    try {
      const owner = await createTestAccount(d1);
      id = String((await createWorkspace(svc, owner)).id);
      await call({ type: "admit", bindingId: id, ticket: crypto.randomUUID() });
      expect(
        await call({ type: "freeze", bindingId: id, recoveryGeneration: 1, operationId }),
      ).toMatchObject({ phase: "freezing" });
    } finally {
      await svc.dispose();
    }
    svc = await startService({ persistRoot });
    try {
      d1 = await svc.d1();
      expect(
        await call({ type: "freeze", bindingId: id, recoveryGeneration: 1, operationId }),
      ).toMatchObject({ phase: "frozen" });
      expect(await call({ type: "admit", bindingId: id, ticket: crypto.randomUUID() })).toBeNull();
      expect(
        await call({
          type: "switch",
          expiresAt: Date.now() + 60000,
          bindingId: id,
          recoveryGeneration: 1,
          operationId,
        }),
      ).toBeNull();
      await expect(grantRpc(d1, id, "rooms")).rejects.toThrow("isolated");
    } finally {
      await svc.dispose();
    }
  } finally {
    rmSync(persistRoot, { recursive: true, force: true });
  }
});

test("only current members see the entire three-day incident window for this operation", async () => {
  service = await startService();
  const db = await service.d1();
  const owner = await createTestAccount(db);
  const other = await createTestAccount(db);
  const workspaceId = String((await createWorkspace(service, owner)).id);
  const site = service;
  const request = (token: string) =>
    site.fetch("/v1/workspaces/" + workspaceId + "/recovery", {
      headers: { Authorization: "Bearer " + token },
    });
  const operationId = crypto.randomUUID();
  await grantRpc(db, workspaceId, "recovery", {
    subject: JSON.stringify({
      type: "freeze",
      operationId,
      bindingId: workspaceId,
      recoveryGeneration: 1,
    }),
  });
  const pointAt = Date.UTC(2026, 11, 21, 11);
  const frozenAt = Date.UTC(2026, 11, 24, 11);
  const timeline = { pointAt, frozenAt, updatedAt: frozenAt };
  await writeRecoveryNotice(db, { workspaceId, operationId, recoveryGeneration: 2, ...timeline });
  expect((await request(other.sessionToken)).status).toBe(404);
  expect(await (await request(owner.sessionToken)).json()).toEqual({
    version: 1,
    phase: "freezing",
    recoveryGeneration: 1,
    timeline,
  });
  const earlier = { ...timeline, pointAt: pointAt - 60_000 };
  await writeRecoveryNotice(db, { workspaceId, operationId, recoveryGeneration: 3, ...earlier });
  expect(await (await request(owner.sessionToken)).json()).toMatchObject({ timeline: earlier });
});

test("an upgraded Workspace reserves its historical Task numbers before the first backup", async () => {
  const persistRoot = mkdtempSync(join(tmpdir(), "sigo-upgrade-numbers-"));
  try {
    const prior = await startService({ persistRoot });
    let id: string;
    try {
      const owner = await createTestAccount(await prior.d1());
      id = String((await createWorkspace(prior, owner)).id);
      const created = await prior.fetch(workspaceSyncRpcBasePath(id) + "/mutate", {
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
            mutationId: "prior",
            type: "tasks.create",
            payload: { id: "prior", title: "Existing Task" },
          },
        }),
      });
      expect(created.status).toBe(200);
    } finally {
      await prior.dispose();
    }
    // The old Service had a WorkspaceStore and D1 roster, but no grant journal.
    rmSync(join(persistRoot, "do", "sigo-server-WorkspaceGrants"), { recursive: true });
    const upgraded = await startService({ persistRoot, workspaceBackups: true });
    try {
      const db = await upgraded.d1();
      await certifyBaseline(db, id);
      const command = async (input: object) =>
        JSON.parse(
          await grantRpc(db, id, "recovery", { subject: JSON.stringify(input) }),
        ) as unknown;
      expect(await command({ type: "status" })).toMatchObject({ phase: "open" });
      const bucket = await upgraded.miniflare.getR2Bucket("POINTS", "workspace-backups");
      const root = "v1/local/" + id + "/";
      const { pointId } = z
        .object({ pointId: z.uuid() })
        .parse(await (await bucket.get(root + "status"))?.json());
      const { payload } = z
        .object({ payload: z.string() })
        .parse(await (await bucket.get(root + pointId + "/manifest"))?.json());
      const { taskNumberLimit } = z
        .object({ taskNumberLimit: z.int().positive() })
        .parse(JSON.parse(payload));
      const op = { operationId: crypto.randomUUID(), bindingId: id, recoveryGeneration: 1 };
      await command({ ...op, type: "freeze" });
      await command({ ...op, type: "freeze" });
      expect(await command({ ...op, type: "candidate" })).toMatchObject({ taskNumberLimit });
    } finally {
      await upgraded.dispose();
    }
  } finally {
    rmSync(persistRoot, { recursive: true, force: true });
  }
});

test("a grant commit interrupted after route initialization can resume the same intent", async () => {
  const persistRoot = mkdtempSync(join(tmpdir(), "sigo-grant-commit-"));
  try {
    const svc = await startService({ persistRoot });
    try {
      const db = await svc.d1();
      const owner = await createTestAccount(db);
      const id = crypto.randomUUID();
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
      const token = await grantRpc(db, id, "baseline");
      const inject = (sql: string) =>
        svc.restart(async () => {
          const root = join(persistRoot, "do");
          for (const file of readdirSync(root, { recursive: true, encoding: "utf8" })) {
            if (!file.endsWith(".sqlite")) continue;
            const sqlite = new DatabaseSync(join(root, file));
            try {
              if (sqlite.prepare("SELECT 1 FROM sqlite_master WHERE name='grant_log'").get())
                sqlite.exec(sql);
            } finally {
              sqlite.close();
            }
          }
        });
      await inject(
        "CREATE TRIGGER block_commit BEFORE INSERT ON grant_log WHEN NEW.event='commit' BEGIN SELECT RAISE(ABORT,'interrupted commit'); END",
      );
      await expect(grantRpc(await svc.d1(), id, "finish", { token })).rejects.toThrow(
        /interrupted commit/u,
      );
      await inject("DROP TRIGGER block_commit");
      const current = await svc.d1();
      await grantRpc(current, id, "finish", { token });
      expect(
        JSON.parse(
          await grantRpc(current, id, "recovery", { subject: JSON.stringify({ type: "status" }) }),
        ),
      ).toMatchObject({ bindingId: id, phase: "open", recoveryGeneration: 1 });
    } finally {
      await svc.dispose();
    }
  } finally {
    rmSync(persistRoot, { recursive: true, force: true });
  }
});
