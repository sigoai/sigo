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
  const db = await svc.d1();
  const owner = await createTestAccount(db);
  const member = await createTestAccount(db);
  const id = String((await createWorkspace(svc, owner)).id);
  const control = String((await createWorkspace(svc, owner, "CTL")).id);
  await addWorkspaceMember(db, id, member);
  const rpc = async (operation: string, data?: unknown): Promise<unknown> =>
    JSON.parse(await grantRpc(db, id, operation, { subject: JSON.stringify(data) }));
  const evidence = async () =>
    z.object({ hash: z.string(), state: z.string() }).parse(await rpc("evidence"));
  const point = await evidence();
  const response = await svc.fetch(
    "/v1/workspaces/" + id + "/members/" + member.accountId + "/role",
    {
      method: "PUT",
      headers: headers(owner.sessionToken),
      body: JSON.stringify({ role: "guest" }),
    },
  );
  expect(response.status).toBe(200);
  const current = await evidence();
  const op = { operationId: crypto.randomUUID(), bindingId: id, recoveryGeneration: 1 };
  const repair = {
    ...op,
    grantHash: current.hash,
    pointGrantHash: point.hash,
    pointGrants: JSON.parse(point.state) as unknown,
    digest: "a".repeat(64),
  };
  return { svc, db, owner, member, id, control, rpc, evidence, repair, op };
}

test("repairing an empty membership table honors the later Guest demotion and isolates one Workspace", async () => {
  const { db, id, member, owner, control, repair, rpc, evidence, op } = await setup();
  const other = await grantRpc(db, control, "evidence");
  await db.prepare("DELETE FROM workspace_memberships WHERE workspace_id=?").bind(id).run();
  const result = await rpc("repair", repair);
  expect(result).toMatchObject({ rosterVersion: 4 });
  expect(await rpc("repair", repair)).toEqual(result);
  expect(await rpc("current")).toBe(true);
  const current = await evidence();
  expect(JSON.parse(current.state)).toMatchObject({
    owner: owner.accountId,
    members: expect.arrayContaining([
      { accountId: owner.accountId, role: "owner" },
      { accountId: member.accountId, role: "guest" },
    ]),
  });
  expect(await rpc("recovery", { ...op, type: "freeze" })).toMatchObject({ phase: "frozen" });
  expect(await grantRpc(db, control, "evidence")).toEqual(other);
  expect(await grantRpc(db, control, "current")).toBe("true");
});

test("switch requires a verified imported candidate with the repaired roster", async () => {
  const { rpc, repair, op } = await setup();
  const result = z.object({ grantHash: z.string() }).parse(await rpc("repair", repair));
  await rpc("recovery", { ...op, type: "freeze" });
  await expect(rpc("install", { ...op, ...result, digest: repair.digest })).rejects.toThrow(
    "Unverified candidate",
  );
  expect(
    await rpc("recovery", { ...op, type: "switch", expiresAt: Date.now() + 60000 }),
  ).toBeNull();
});

test("A live Workspace still holds its address when the claim row is missing", async () => {
  const { svc, db, id, owner } = await setup();
  await db.prepare("DELETE FROM workspace_addresses WHERE workspace_id=?").bind(id).run();
  const response = await svc.fetch("/v1/workspaces/address?address=pay", {
    headers: headers(owner.sessionToken),
  });
  expect(await response.json()).toEqual({ available: false, suggestion: "pay-2" });
  const other = await createTestAccount(db);
  const attempt = await svc.fetch("/v1/workspaces", {
    method: "POST",
    headers: headers(other.sessionToken),
    body: JSON.stringify({ name: "Another", key: "PAY", color: "tile-1", address: "pay" }),
  });
  expect(attempt.status).toBe(409);
});

test("Repair restores a missing claim for the current Workspace URL", async () => {
  const { svc, db, id, rpc, repair, owner } = await setup();
  await db.prepare("DELETE FROM workspace_addresses WHERE workspace_id=?").bind(id).run();
  await rpc("repair", repair);
  expect(
    await db
      .prepare("SELECT workspace_id FROM workspace_addresses WHERE address='pay'")
      .first("workspace_id"),
  ).toBe(id);
  const other = await createTestAccount(db);
  const attempt = await svc.fetch("/v1/workspaces", {
    method: "POST",
    headers: headers(other.sessionToken),
    body: JSON.stringify({ name: "Another", key: "PAY", color: "tile-1", address: "pay" }),
  });
  expect(attempt.status).toBe(409);
  const resolved = await svc.fetch("/v1/workspaces/resolve-address?address=pay", {
    headers: headers(owner.sessionToken),
  });
  expect(await resolved.json()).toMatchObject({ kind: "member", workspace: { id } });
});

test("Repair refuses an address claimed by a different Workspace and rolls back", async () => {
  const { db, id, control, rpc, repair } = await setup();
  await db
    .prepare("UPDATE workspace_addresses SET workspace_id=? WHERE address='pay'")
    .bind(control)
    .run();
  const before = await db
    .prepare("SELECT roster_version FROM workspaces WHERE id=?")
    .bind(id)
    .first();
  await expect(rpc("repair", repair)).rejects.toThrow("Workspace address taken");
  expect(
    await db.prepare("SELECT roster_version FROM workspaces WHERE id=?").bind(id).first(),
  ).toEqual(before);
  expect(
    await db
      .prepare("SELECT workspace_id FROM workspace_addresses WHERE address='pay'")
      .first("workspace_id"),
  ).toBe(control);
});

test("a missing registry row is reconstructed with the current authority and original route", async () => {
  const { rpc, repair, op, db, id } = await setup();
  const point = z
    .object({
      registry: z.object({
        name: z.string(),
        address: z.string(),
        color: z.string(),
        createdAt: z.number(),
        updatedAt: z.number(),
      }),
      grantHash: z.string(),
      grants: z.unknown(),
    })
    .parse(await rpc("capture"));
  await db.prepare("DELETE FROM workspaces WHERE id=?").bind(id).run();
  await rpc("repair", {
    ...repair,
    registry: point.registry,
    pointGrantHash: point.grantHash,
    pointGrants: point.grants,
  });
  expect(await rpc("current")).toBe(true);
  expect(
    await db.prepare("SELECT address FROM workspaces WHERE id=?").bind(id).first("address"),
  ).toBe(point.registry.address);
  expect(await rpc("recovery", { ...op, type: "freeze" })).toMatchObject({
    phase: "frozen",
    bindingId: id,
    recoveryGeneration: 1,
  });
});

test("an invalid anchor or an unfinished revocation cannot authorize repair", async () => {
  const { db, id, owner, member, rpc, repair } = await setup();
  await expect(rpc("repair", { ...repair, pointGrantHash: "0".repeat(64) })).rejects.toThrow(
    "anchor",
  );
  await grantRpc(db, id, "removeWorkspaceMember", {
    actor: owner.accountId,
    subject: member.accountId,
  });
  await expect(rpc("repair", repair)).rejects.toThrow("proof changed");
  expect(await rpc("current")).toBe(false);
});

test("a permanent deletion supersedes a reviewed point before its repair", async () => {
  const { db, id, rpc, repair, op } = await setup();
  await db
    .prepare(
      "INSERT INTO workspace_purges(workspace_id,version,roster_version,decided_at,reason) VALUES(?,1,3,1,'account')",
    )
    .bind(id)
    .run();
  await expect(rpc("repair", repair)).rejects.toThrow("unavailable");
  expect(await rpc("recovery", { ...op, type: "freeze" })).toBeNull();
});

test("an account entering deletion while frozen blocks the candidate", async () => {
  const { db, member, rpc, repair, op } = await setup();
  await rpc("repair", repair);
  await rpc("recovery", { ...op, type: "freeze" });
  await db.prepare("UPDATE accounts SET deleting=1 WHERE id=?").bind(member.accountId).run();
  expect(await rpc("recovery", { ...op, type: "candidate" })).toBeNull();
});

test("repair revokes an old invitation that was rolled back to pending", async () => {
  const { db, id, owner, repair, rpc } = await setup();
  await db
    .prepare(
      "INSERT INTO workspace_invitations(id,workspace_id,email,role,invited_by,token_hash,status,expires_at,created_at) VALUES('revoked',?,'other@example.test','member',?,'inert','pending',?,1)",
    )
    .bind(id, owner.accountId, Date.now() + 60000)
    .run();
  await rpc("repair", repair);
  expect(await rpc("current")).toBe(true);
});
