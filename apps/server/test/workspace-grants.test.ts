import assert from "node:assert/strict";

import { accountTokenSchema } from "@sigo/accounts/contract";
import {
  workspaceAttachmentPath,
  workspaceAttachmentUploadPath,
  workspaceAttachmentUploadResponseSchema,
} from "@sigo/collab/schema";
import { WORKSPACE_SYNC_PROTOCOL, workspaceSyncPath } from "@sigo/workspaces/contract";
import { afterEach, expect, test } from "vitest";
import { z } from "zod";

import { createTestAccount, seedSigningKey } from "./accounts.ts";
import { grantRpc } from "./grant-fixtures.ts";
import { created } from "./personal-access-tokens.ts";
import { startService, type TestService } from "./service.ts";
import { createWorkspace, getWorkspace, headers } from "./workspace-members-helpers.ts";
import { addWorkspaceMember } from "./workspaces.ts";

let service: TestService | undefined;
afterEach(async () => {
  await service?.dispose();
  service = undefined;
});

test("a paused Member cannot use a Host credential or regain access by rolling back D1", async () => {
  service = await startService();
  const d1 = await service.d1();
  await seedSigningKey(d1);
  const owner = await createTestAccount(d1);
  const member = await createTestAccount(d1);
  const id = String((await createWorkspace(service, owner)).id);
  await addWorkspaceMember(d1, id, member);
  const pat = await created(service, member.sessionToken, { name: "Host", expiresInDays: 7 });
  const issued = await service.fetch("/api/auth/token", { headers: headers(pat.token) });
  const { token } = accountTokenSchema.parse(await issued.json());
  const pause = () =>
    grantRpc(d1, id, "setMemberPaused", { subject: member.accountId, applied: true });
  const running = service;
  const read = (credential: string) =>
    running.fetch(`/v1/workspaces/${id}`, { headers: headers(credential) });
  for (const credential of [pat.token, token]) expect((await read(credential)).status).toBe(200);
  expect(await pause()).toBe("true");
  expect(await pause()).toBe("true");
  for (const credential of [pat.token, token]) {
    expect((await read(credential)).status).toBe(404);
    expect(
      (
        await service.dispatchApi(workspaceSyncPath(id), {
          headers: {
            Upgrade: "websocket",
            "x-sigo-recovery-generation": "1",
            "Sec-WebSocket-Protocol": `${WORKSPACE_SYNC_PROTOCOL}, ${credential}`,
          },
        })
      ).status,
    ).toBe(404);
  }
  await d1
    .prepare("UPDATE workspace_memberships SET paused=0 WHERE workspace_id=? AND account_id=?")
    .bind(id, member.accountId)
    .run();
  expect((await read(pat.token)).status).toBe(404);
  expect(await pause()).toBe("false");
});

test("a forged D1 membership cannot grant access, even with a newer roster version", async () => {
  service = await startService();
  const d1 = await service.d1();
  const owner = await createTestAccount(d1);
  const other = await createTestAccount(d1);
  const { id } = await createWorkspace(service, owner);
  expect((await getWorkspace(service, owner, id)).status).toBe(200);
  await d1.batch([
    d1
      .prepare(
        "INSERT INTO workspace_memberships (workspace_id, account_id, role, joined_at, via) VALUES (?, ?, 'member', ?, 'link')",
      )
      .bind(id, other.accountId, Date.now()),
    d1.prepare("UPDATE workspaces SET roster_version=roster_version+1 WHERE id=?").bind(id),
  ]);
  expect((await getWorkspace(service, other, id)).status).toBe(404);
});

test("a revoked invitation cannot be revived by a D1 rollback", async () => {
  service = await startService({ email: "recording" });
  const d1 = await service.d1();
  const owner = await createTestAccount(d1);
  const other = await createTestAccount(d1, { email: "member@example.com" });
  const id = String((await createWorkspace(service, owner)).id);
  const invite = await service.fetch(`/v1/workspaces/${id}/invitations`, {
    method: "POST",
    headers: headers(owner.sessionToken),
    body: JSON.stringify({ emails: ["member@example.com"], role: "member" }),
  });
  expect(invite.status).toBe(200);
  const row = await d1
    .prepare("SELECT id FROM workspace_invitations WHERE workspace_id=?")
    .bind(id)
    .first<{ id: string }>();
  if (!row) throw new Error("Missing invitation");
  expect(
    (
      await service.fetch(`/v1/workspaces/${id}/invitations/${row.id}/revoke`, {
        method: "POST",
        headers: headers(owner.sessionToken),
      })
    ).status,
  ).toBe(200);
  await d1
    .prepare("UPDATE workspace_invitations SET status='pending', responded_at=NULL WHERE id=?")
    .bind(row.id)
    .run();
  const response = await service.fetch("/v1/workspaces/invitations/accept", {
    method: "POST",
    headers: headers(other.sessionToken),
    body: JSON.stringify({ invitationId: row.id }),
  });
  expect(response.status).toBe(404);
});

test.each(["transfer", "demotion", "removal"] as const)(
  "D1 rollback cannot restore a grant after %s",
  async (kind) => {
    service = await startService();
    const d1 = await service.d1();
    const owner = await createTestAccount(d1);
    const member = await createTestAccount(d1);
    const id = String((await createWorkspace(service, owner)).id);
    await addWorkspaceMember(d1, id, member);
    const path = `/v1/workspaces/${id}`;
    const target = member.accountId;
    if (kind === "transfer") {
      assert.equal(
        (
          await service.fetch(path + "/transfer", {
            method: "POST",
            headers: headers(owner.sessionToken),
            body: JSON.stringify({ toAccountId: target }),
          })
        ).status,
        201,
      );
      assert.equal(
        (
          await service.fetch(path + "/transfer/accept", {
            method: "POST",
            headers: headers(member.sessionToken),
            body: "{}",
          })
        ).status,
        200,
      );
      await d1.batch([
        d1
          .prepare(
            "UPDATE workspace_memberships SET role='member' WHERE workspace_id=? AND account_id=?",
          )
          .bind(id, target),
        d1
          .prepare(
            "UPDATE workspace_memberships SET role='owner' WHERE workspace_id=? AND account_id=?",
          )
          .bind(id, owner.accountId),
        d1.prepare("UPDATE workspaces SET owner_account_id=? WHERE id=?").bind(owner.accountId, id),
      ]);
    } else if (kind === "demotion") {
      assert.equal(
        (
          await service.fetch(path + "/members/" + target + "/role", {
            method: "PUT",
            headers: headers(owner.sessionToken),
            body: JSON.stringify({ role: "guest" }),
          })
        ).status,
        200,
      );
      await d1
        .prepare(
          "UPDATE workspace_memberships SET role='member' WHERE workspace_id=? AND account_id=?",
        )
        .bind(id, target)
        .run();
    } else {
      assert.equal(
        (
          await service.fetch(path + "/members/" + target, {
            method: "DELETE",
            headers: headers(owner.sessionToken),
          })
        ).status,
        200,
      );
      await d1
        .prepare(
          "INSERT INTO workspace_memberships (workspace_id, account_id, role, joined_at, via) VALUES (?, ?, 'member', ?, 'link')",
        )
        .bind(id, target, Date.now())
        .run();
    }
    const actor = kind === "transfer" ? owner : member;
    expect((await getWorkspace(service, actor, id)).status).toBe(404);
    expect(
      (
        await service.dispatchApi(workspaceSyncPath(id), {
          headers: {
            Upgrade: "websocket",
            "x-sigo-recovery-generation": "1",
            "Sec-WebSocket-Protocol": `${WORKSPACE_SYNC_PROTOCOL}, ${actor.sessionToken}`,
          },
        })
      ).status,
    ).toBe(404);
    const evidence = z
      .object({ phase: z.literal("commit"), state: z.string() })
      .parse(JSON.parse(await grantRpc(d1, id, "evidence")));
    const proof = z
      .object({
        owner: z.string(),
        members: z.array(z.object({ accountId: z.string(), role: z.string() })),
      })
      .parse(JSON.parse(evidence.state));
    expect(proof.owner).toBe(kind === "transfer" ? target : owner.accountId);
    expect(proof.members.find((m) => m.accountId === target)?.role).toBe(
      { transfer: "owner", demotion: "guest", removal: undefined }[kind],
    );
  },
);

test("an interrupted transfer fences both sides, a warm socket and an old file URL", async () => {
  service = await startService();
  const d1 = await service.d1();
  const owner = await createTestAccount(d1);
  const member = await createTestAccount(d1);
  const id = String((await createWorkspace(service, owner)).id);
  await addWorkspaceMember(d1, id, member);
  expect(
    (
      await service.fetch(`/v1/workspaces/${id}/transfer`, {
        method: "POST",
        headers: headers(owner.sessionToken),
        body: JSON.stringify({ toAccountId: member.accountId }),
      })
    ).status,
  ).toBe(201);
  const file = await service.dispatchApi(workspaceAttachmentUploadPath(id), {
    method: "POST",
    headers: {
      Authorization: `Bearer ${owner.sessionToken}`,
      "Content-Type": "text/plain",
      "Content-Length": "4",
    },
    body: "test",
  });
  expect(file.status).toBe(201);
  const { id: attachmentId } = workspaceAttachmentUploadResponseSchema.parse(await file.json());
  const url = workspaceAttachmentPath(id, attachmentId);
  expect((await service.fetch(url, { headers: headers(owner.sessionToken) })).status).toBe(200);
  const { webSocket } = await service.dispatchApi(workspaceSyncPath(id), {
    headers: {
      Upgrade: "websocket",
      "x-sigo-recovery-generation": "1",
      "Sec-WebSocket-Protocol": `${WORKSPACE_SYNC_PROTOCOL}, ${owner.sessionToken}`,
    },
  });
  if (!webSocket) throw new Error("Missing live socket");
  webSocket.accept();
  const closed = new Promise<number>((resolve) =>
    webSocket.addEventListener("close", (e) => resolve(e.code)),
  );
  await grantRpc(d1, id, "acceptWorkspaceTransfer", { actor: member.accountId });
  // Refused, but not as `NOT_FOUND`: a client that hears that erases what it holds of the Workspace.
  expect((await getWorkspace(service, owner, id)).status).toBe(503);
  expect((await service.fetch(url, { headers: headers(owner.sessionToken) })).status).toBe(404);
  webSocket.send("stale");
  await expect(closed).resolves.toBe(1013);
  await d1.batch([
    d1
      .prepare(
        "UPDATE workspace_memberships SET role='member' WHERE workspace_id=? AND account_id=?",
      )
      .bind(id, owner.accountId),
    d1
      .prepare(
        "UPDATE workspace_memberships SET role='owner' WHERE workspace_id=? AND account_id=?",
      )
      .bind(id, member.accountId),
    d1.prepare("UPDATE workspaces SET owner_account_id=? WHERE id=?").bind(member.accountId, id),
  ]);
  expect((await getWorkspace(service, member, id)).status).toBe(503);
});

test("a missing baseline never bootstraps from the registry", async () => {
  service = await startService();
  const d1 = await service.d1();
  const owner = await createTestAccount(d1);
  const id = crypto.randomUUID();
  await d1.batch([
    d1
      .prepare(
        "INSERT INTO workspaces(id,owner_account_id,name,key,address,color,version,created_at,updated_at) VALUES(?,?,'Test','TST','test','tile-1',1,1,1)",
      )
      .bind(id, owner.accountId),
    d1
      .prepare(
        "INSERT INTO workspace_memberships(workspace_id,account_id,role,joined_at,via) VALUES(?,?,'owner',1,'created')",
      )
      .bind(id, owner.accountId),
  ]);
  expect((await getWorkspace(service, owner, id)).status).toBe(404);
  expect(await grantRpc(d1, id, "evidence")).toBe("null");
});

test("confirmation cannot bless a rolled-back removal or an unrelated D1 grant", async () => {
  service = await startService();
  const d1 = await service.d1();
  const owner = await createTestAccount(d1);
  const member = await createTestAccount(d1);
  const outsider = await createTestAccount(d1);
  const id = String((await createWorkspace(service, owner)).id);
  await addWorkspaceMember(d1, id, member);
  const token = await grantRpc(d1, id, "removeWorkspaceMember", {
    actor: owner.accountId,
    subject: member.accountId,
  });
  await expect(grantRpc(d1, id, "finish", { token })).rejects.toThrow(
    /Unexpected Workspace grant change/,
  );
  expect((await getWorkspace(service, member, id)).status).toBe(503);
  await d1
    .prepare("UPDATE workspace_memberships SET account_id=? WHERE workspace_id=? AND account_id=?")
    .bind(outsider.accountId, id, member.accountId)
    .run();
  await expect(grantRpc(d1, id, "finish", { token })).rejects.toThrow(
    /Unexpected Workspace grant change/,
  );
  expect((await getWorkspace(service, outsider, id)).status).toBe(503);
  expect(JSON.parse(await grantRpc(d1, id, "evidence"))).toMatchObject({
    phase: "intent",
    subject: member.accountId,
  });
});
