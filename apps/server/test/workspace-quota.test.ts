import assert from "node:assert/strict";

import { afterEach, describe, test } from "vitest";

import { createTestAccount, type TestAccount } from "./accounts.ts";
import { startService, type TestService } from "./service.ts";

// Per-person Workspace ownership and join quota rules (ADR-0052, SIGO-590) through the built API Worker on miniflare D1:
// Free limits (1 owned live Workspace, 1 joined non-owned Member Workspace, Guests unlimited, leave frees immediately, restore
// checks quota, Guest -> Member checks quota, `needsUpgrade` on invitations while still sending), Pro/Max unlimited,
// and official always-allow behavior unchanged.

const WEB = "https://web.test";

function headers(token?: string): Record<string, string> {
  return {
    Origin: WEB,
    "Content-Type": "application/json",
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
}

async function json(response: Response): Promise<Record<string, unknown>> {
  const value: unknown = await response.json();
  assert.ok(value && typeof value === "object" && !Array.isArray(value));
  return { ...value };
}

async function array(response: Response): Promise<Record<string, unknown>[]> {
  assert.equal(response.status, 200);
  const value: unknown = await response.json();
  assert.ok(Array.isArray(value));
  return value.map((item: unknown) => {
    assert.ok(item && typeof item === "object" && !Array.isArray(item));
    return Object.fromEntries(Object.entries(item));
  });
}

function tokenFromEmailLink(link: string): string {
  const parsed = new URL(link);
  const match = /^\/join\/([^/?#]+)$/.exec(parsed.pathname);
  assert.ok(match?.[1], `Expected /join/<token> link, got ${link}`);
  return decodeURIComponent(match[1]);
}

async function createWorkspaceRaw(
  svc: TestService,
  owner: TestAccount,
  name: string,
  key: string,
): Promise<Response> {
  return svc.fetch("/v1/workspaces", {
    method: "POST",
    headers: headers(owner.sessionToken),
    body: JSON.stringify({ name, key, address: key.toLowerCase(), color: "tile-1" }),
  });
}

async function createWorkspace(svc: TestService, owner: TestAccount, name: string, key: string) {
  const res = await createWorkspaceRaw(svc, owner, name, key);
  assert.equal(res.status, 201);
  return json(res);
}

async function inviteEmail(
  svc: TestService,
  inviter: TestAccount,
  workspaceId: string,
  email: string,
  role: "member" | "guest",
) {
  const res = await svc.fetch(`/v1/workspaces/${workspaceId}/invitations`, {
    method: "POST",
    headers: headers(inviter.sessionToken),
    body: JSON.stringify({ emails: [email], role }),
  });
  assert.equal(res.status, 200);
  const body = await json(res);
  const results = body.results as Record<string, unknown>[];
  assert.equal(results.length, 1);
  const item = results[0];
  assert.ok(item);
  return item;
}

describe("Workspace per-person ownership and join quotas (SIGO-590)", () => {
  let service: TestService | undefined;
  afterEach(async () => {
    await service?.dispose();
    service = undefined;
  });

  test("Free plan enforces 1 owned live Workspace on create and restore; deleting frees the slot", async () => {
    service = await startService({ workspaceEntitlement: "plan" });
    const d1 = await service.d1();
    const alice = await createTestAccount(d1, { name: "Alice", email: "alice@example.com" });

    // Creating the 1st Workspace succeeds.
    const first = await createWorkspace(service, alice, "Payments", "PAY");

    // Creating a 2nd live Workspace is rejected with WORKSPACE_LIMIT_REACHED.
    const secondRes = await createWorkspaceRaw(service, alice, "Design", "DES");
    assert.equal(secondRes.status, 409);
    assert.equal((await json(secondRes)).code, "WORKSPACE_LIMIT_REACHED");

    // Soft-deleting the 1st Workspace does not count toward ownership quota, so creating a replacement succeeds.
    const delFirst = await service.fetch(`/v1/workspaces/${String(first.id)}`, {
      method: "DELETE",
      headers: headers(alice.sessionToken),
      body: JSON.stringify({ version: 1 }),
    });
    assert.equal(delFirst.status, 200);

    const replacement = await createWorkspace(service, alice, "Design", "DES");

    // Restoring the deleted Workspace while already owning 1 live Workspace is rejected with WORKSPACE_LIMIT_REACHED.
    const restoreBlocked = await service.fetch(`/v1/workspaces/${String(first.id)}/restore`, {
      method: "POST",
      headers: headers(alice.sessionToken),
      body: JSON.stringify({}),
    });
    assert.equal(restoreBlocked.status, 409);
    assert.equal((await json(restoreBlocked)).code, "WORKSPACE_LIMIT_REACHED");

    // Deleting the replacement frees the slot; restoring the original Workspace now succeeds.
    const delReplacement = await service.fetch(`/v1/workspaces/${String(replacement.id)}`, {
      method: "DELETE",
      headers: headers(alice.sessionToken),
      body: JSON.stringify({ version: 1 }),
    });
    assert.equal(delReplacement.status, 200);

    const restoreOk = await service.fetch(`/v1/workspaces/${String(first.id)}/restore`, {
      method: "POST",
      headers: headers(alice.sessionToken),
      body: JSON.stringify({}),
    });
    assert.equal(restoreOk.status, 200);
    assert.equal((await json(restoreOk)).id, first.id);
  });

  test("Free plan limits joined Member Workspaces to 1, exempts Guests, frees immediately on leave, and flags needsUpgrade", async () => {
    service = await startService({ workspaceEntitlement: "plan" });
    const d1 = await service.d1();
    const ownerA = await createTestAccount(d1, { name: "Ana", email: "ana@example.com" });
    const ownerB = await createTestAccount(d1, { name: "Leen", email: "leen@example.com" });
    const ownerC = await createTestAccount(d1, { name: "Ken", email: "ken@example.com" });
    const mei = await createTestAccount(d1, { name: "Mei", email: "mei@example.com" });

    // Even if owners are Pro, a Free invitee's own plan decides their join quota (ADR-0052).
    await service.setAccountPlan("pro", ownerA.accountId);
    await service.setAccountPlan("pro", ownerB.accountId);
    await service.setAccountPlan("max", ownerC.accountId);

    const workspaceA = await createWorkspace(service, ownerA, "Design Crit", "DSC");
    const workspaceB = await createWorkspace(service, ownerB, "Payments", "PAY");
    const workspaceC = await createWorkspace(service, ownerC, "Billing", "BIL");

    // Owning 1 Workspace uses a separate quota from joining 1 other Workspace as Member.
    await createWorkspace(service, mei, "Mei Personal", "MEI");

    // Pre-check and invitation for 1st joined Workspace: needsUpgrade is false.
    const checkBefore = await json(
      await service.fetch(`/v1/workspaces/${String(workspaceA.id)}/invitations/check`, {
        method: "POST",
        headers: headers(ownerA.sessionToken),
        body: JSON.stringify({ emails: [mei.email, "newperson@example.com"], role: "member" }),
      }),
    );
    assert.deepEqual(checkBefore.results, [
      { email: "mei@example.com", needsUpgrade: false },
      { email: "newperson@example.com", needsUpgrade: false },
    ]);

    const inviteA = await inviteEmail(service, ownerA, String(workspaceA.id), mei.email, "member");
    assert.equal(inviteA.status, "sent");
    assert.equal(inviteA.needsUpgrade, false);

    // Mei accepts 1st joined Workspace as Member -> succeeds.
    const emailsAfterA = await service.sentEmails();
    const tokenA = tokenFromEmailLink(emailsAfterA[0]?.links[0] ?? "");
    const acceptA = await service.fetch("/v1/workspaces/invitations/accept", {
      method: "POST",
      headers: headers(mei.sessionToken),
      body: JSON.stringify({ token: tokenA }),
    });
    assert.equal(acceptA.status, 200);

    // Pre-check for 2nd joined Workspace: Member flags needsUpgrade=true; Guest flags needsUpgrade=false.
    const checkMember = await json(
      await service.fetch(`/v1/workspaces/${String(workspaceB.id)}/invitations/check`, {
        method: "POST",
        headers: headers(ownerB.sessionToken),
        body: JSON.stringify({ emails: [mei.email, "fresh@example.com"], role: "member" }),
      }),
    );
    assert.deepEqual(checkMember.results, [
      { email: "mei@example.com", needsUpgrade: true },
      { email: "fresh@example.com", needsUpgrade: false },
    ]);
    const checkGuest = await json(
      await service.fetch(`/v1/workspaces/${String(workspaceB.id)}/invitations/check`, {
        method: "POST",
        headers: headers(ownerB.sessionToken),
        body: JSON.stringify({ emails: [mei.email], role: "guest" }),
      }),
    );
    assert.deepEqual(checkGuest.results, [{ email: "mei@example.com", needsUpgrade: false }]);

    // Inviting Mei as Member to Workspace B STILL sends the invitation and flags needsUpgrade=true.
    const inviteB = await inviteEmail(service, ownerB, String(workspaceB.id), mei.email, "member");
    assert.equal(inviteB.status, "sent");
    assert.equal(inviteB.needsUpgrade, true);
    const invB = inviteB.invitation as Record<string, unknown>;
    assert.equal(invB.needsUpgrade, true);

    const emailsAfterB = await service.sentEmails();
    assert.equal(emailsAfterB.length, 2);
    const tokenB = tokenFromEmailLink(emailsAfterB[1]?.links[0] ?? "");

    // Owner's pending list also marks needsUpgrade=true.
    const pendingB = await array(
      await service.fetch(`/v1/workspaces/${String(workspaceB.id)}/invitations`, {
        headers: headers(ownerB.sessionToken),
      }),
    );
    assert.equal(pendingB[0]?.needsUpgrade, true);

    // Preview on `/join/<token>` returns canJoin=false and joinedWorkspaceName="Design Crit".
    const previewB = await json(
      await service.fetch("/v1/workspaces/invitations/preview", {
        method: "POST",
        headers: headers(mei.sessionToken),
        body: JSON.stringify({ token: tokenB }),
      }),
    );
    assert.equal(previewB.status, "pending");
    assert.deepEqual(previewB.viewer, {
      email: mei.email,
      name: mei.name,
      alreadyMember: false,
      emailMatches: true,
      canJoin: false,
      joinedWorkspaceName: "Design Crit",
    });

    // Inbox lists the invitation with canJoin=false (`Upgrade to join`).
    const inboxOver = await json(
      await service.fetch("/v1/workspaces/inbox", { headers: headers(mei.sessionToken) }),
    );
    const inboxItems = inboxOver.items as Record<string, unknown>[];
    assert.equal(inboxItems.length, 1);
    assert.equal(inboxItems[0]?.canJoin, false);

    // Attempting to accept Workspace B as Member is rejected with JOIN_LIMIT_REACHED.
    const acceptBBlocked = await service.fetch("/v1/workspaces/invitations/accept", {
      method: "POST",
      headers: headers(mei.sessionToken),
      body: JSON.stringify({ token: tokenB }),
    });
    assert.equal(acceptBBlocked.status, 409);
    assert.equal((await json(acceptBBlocked)).code, "JOIN_LIMIT_REACHED");

    // Joining Workspace C as Guest is unlimited and never blocked.
    const inviteC = await inviteEmail(service, ownerC, String(workspaceC.id), mei.email, "guest");
    assert.equal(inviteC.status, "sent");
    assert.equal(inviteC.needsUpgrade, false);
    const emailsAfterC = await service.sentEmails();
    const tokenC = tokenFromEmailLink(emailsAfterC[2]?.links[0] ?? "");
    const acceptCOk = await service.fetch("/v1/workspaces/invitations/accept", {
      method: "POST",
      headers: headers(mei.sessionToken),
      body: JSON.stringify({ token: tokenC }),
    });
    assert.equal(acceptCOk.status, 200);

    // Owner C sees Mei as a Guest with needsUpgradeForMember=true and cannot promote her to Member.
    const membersC = await array(
      await service.fetch(`/v1/workspaces/${String(workspaceC.id)}/members`, {
        headers: headers(ownerC.sessionToken),
      }),
    );
    const meiRowC = membersC.find((row) => row.accountId === mei.accountId);
    assert.equal(meiRowC?.role, "guest");
    assert.equal(meiRowC?.needsUpgradeForMember, true);

    const promoteBlocked = await service.fetch(
      `/v1/workspaces/${String(workspaceC.id)}/members/${mei.accountId}/role`,
      {
        method: "PUT",
        headers: headers(ownerC.sessionToken),
        body: JSON.stringify({ role: "member" }),
      },
    );
    assert.equal(promoteBlocked.status, 409);
    assert.equal((await json(promoteBlocked)).code, "JOIN_LIMIT_REACHED");

    // Leaving Workspace A immediately frees the join slot.
    const leaveA = await service.fetch(`/v1/workspaces/${String(workspaceA.id)}/leave`, {
      method: "POST",
      headers: headers(mei.sessionToken),
      body: JSON.stringify({}),
    });
    assert.equal(leaveA.status, 200);

    // Now Workspace B preview reports canJoin=true and accepting Workspace B succeeds immediately.
    const previewBAfterLeave = await json(
      await service.fetch("/v1/workspaces/invitations/preview", {
        method: "POST",
        headers: headers(mei.sessionToken),
        body: JSON.stringify({ token: tokenB }),
      }),
    );
    assert.equal((previewBAfterLeave.viewer as Record<string, unknown>).canJoin, true);

    const acceptBOk = await service.fetch("/v1/workspaces/invitations/accept", {
      method: "POST",
      headers: headers(mei.sessionToken),
      body: JSON.stringify({ token: tokenB }),
    });
    assert.equal(acceptBOk.status, 200);
  });

  test("Pro and Max plans lift all ownership and join limits; official always-allow keeps production unchanged", async () => {
    service = await startService({ workspaceEntitlement: "plan" });
    const d1 = await service.d1();
    const proUser = await createTestAccount(d1, { name: "Pro", email: "pro@example.com" });
    const maxUser = await createTestAccount(d1, { name: "Max", email: "max@example.com" });
    const owner1 = await createTestAccount(d1, { name: "Owner1", email: "o1@example.com" });
    const owner2 = await createTestAccount(d1, { name: "Owner2", email: "o2@example.com" });

    await service.setAccountPlan("pro", proUser.accountId);
    await service.setAccountPlan("max", maxUser.accountId);
    await service.setAccountPlan("pro", owner1.accountId);
    await service.setAccountPlan("pro", owner2.accountId);

    // Pro and Max can own multiple live Workspaces and restore while owning others.
    const p1 = await createWorkspace(service, proUser, "Pro One", "PRO");
    await createWorkspace(service, proUser, "Pro Two", "PRT");
    assert.equal(
      (
        await service.fetch(`/v1/workspaces/${String(p1.id)}`, {
          method: "DELETE",
          headers: headers(proUser.sessionToken),
          body: JSON.stringify({ version: 1 }),
        })
      ).status,
      200,
    );
    assert.equal(
      (
        await service.fetch(`/v1/workspaces/${String(p1.id)}/restore`, {
          method: "POST",
          headers: headers(proUser.sessionToken),
          body: JSON.stringify({}),
        })
      ).status,
      200,
    );

    await createWorkspace(service, maxUser, "Max One", "MAX");
    await createWorkspace(service, maxUser, "Max Two", "MXT");

    // Pro can join multiple other Workspaces as Member and be promoted from Guest -> Member without limit.
    const s1 = await createWorkspace(service, owner1, "One", "ONE");
    const s2 = await createWorkspace(service, owner2, "Two", "TWO");

    const inv1 = await inviteEmail(service, owner1, String(s1.id), proUser.email, "member");
    assert.equal(inv1.needsUpgrade, false);
    const inv2 = await inviteEmail(service, owner2, String(s2.id), proUser.email, "guest");
    assert.equal(inv2.needsUpgrade, false);
    const emails = await service.sentEmails();

    assert.equal(
      (
        await service.fetch("/v1/workspaces/invitations/accept", {
          method: "POST",
          headers: headers(proUser.sessionToken),
          body: JSON.stringify({ token: tokenFromEmailLink(emails[0]?.links[0] ?? "") }),
        })
      ).status,
      200,
    );
    assert.equal(
      (
        await service.fetch("/v1/workspaces/invitations/accept", {
          method: "POST",
          headers: headers(proUser.sessionToken),
          body: JSON.stringify({ token: tokenFromEmailLink(emails[1]?.links[0] ?? "") }),
        })
      ).status,
      200,
    );

    const promotePro = await service.fetch(
      `/v1/workspaces/${String(s2.id)}/members/${proUser.accountId}/role`,
      {
        method: "PUT",
        headers: headers(owner2.sessionToken),
        body: JSON.stringify({ role: "member" }),
      },
    );
    assert.equal(promotePro.status, 200);

    await service.dispose();
    service = undefined;

    // Official always-allow production Worker allows owning and joining >1 Workspaces with needsUpgrade=false.
    service = await startService({ email: "recording" });
    const prodD1 = await service.d1();
    const user = await createTestAccount(prodD1, { name: "User", email: "user@example.com" });
    const host1 = await createTestAccount(prodD1, { name: "Host1", email: "h1@example.com" });
    const host2 = await createTestAccount(prodD1, { name: "Host2", email: "h2@example.com" });

    await createWorkspace(service, user, "First", "FST");
    await createWorkspace(service, user, "Second", "SND");

    const hs1 = await createWorkspace(service, host1, "Host One", "HSO");
    const hs2 = await createWorkspace(service, host2, "Host Two", "HST");
    const hInv1 = await inviteEmail(service, host1, String(hs1.id), user.email, "member");
    const hInv2 = await inviteEmail(service, host2, String(hs2.id), user.email, "member");
    assert.equal(hInv1.needsUpgrade, false);
    assert.equal(hInv2.needsUpgrade, false);
    const prodEmails = await service.sentEmails();
    for (const mail of prodEmails) {
      assert.equal(
        (
          await service.fetch("/v1/workspaces/invitations/accept", {
            method: "POST",
            headers: headers(user.sessionToken),
            body: JSON.stringify({ token: tokenFromEmailLink(mail.links[0] ?? "") }),
          })
        ).status,
        200,
      );
    }
  });
});
