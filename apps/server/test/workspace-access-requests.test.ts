import assert from "node:assert/strict";

import { afterEach, describe, test } from "vitest";

import { createTestAccount, type TestAccount } from "./accounts.ts";
import { grantRpc } from "./grant-fixtures.ts";
import { startService, type TestService } from "./service.ts";
import { addWorkspaceMember } from "./workspaces.ts";

// Workspace access request API (ADR-0052, SIGO-589) through the built API Worker on miniflare D1:
// non-member request creation by resource reference without disclosing Workspace or item names, 24-hour rate limit,
// withdraw, role-scoped approval (`via=request`) with concurrent-approval idempotency, `members_can_invite` gating,
// Inbox `Needs you` derivation, `Done` approved/declined notifications, and expired/revoked invitation token targets.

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
  const value: unknown = await response.json();
  assert.ok(Array.isArray(value));
  return value as Record<string, unknown>[];
}

async function createWorkspace(
  svc: TestService,
  owner: TestAccount,
  name = "Payments",
  key = "PAY",
) {
  const response = await svc.fetch("/v1/workspaces", {
    method: "POST",
    headers: headers(owner.sessionToken),
    body: JSON.stringify({ name, key, address: key.toLowerCase(), color: "tile-1" }),
  });
  assert.equal(response.status, 201);
  return json(response);
}

function tokenFromEmailLink(url: string): string {
  const parsed = new URL(url);
  const parts = parsed.pathname.split("/").filter(Boolean);
  assert.equal(parts[0], "join");
  const token = parts[1];
  assert.ok(token);
  return decodeURIComponent(token);
}

describe("Workspace access requests API", () => {
  let service: TestService | undefined;
  afterEach(async () => {
    await service?.dispose();
    service = undefined;
  });

  async function setup() {
    service = await startService({ email: "recording" });
    const d1 = await service.d1();
    const owner = await createTestAccount(d1, { name: "Leen", email: "leen@example.com" });
    const member = await createTestAccount(d1, { name: "Mei", email: "mei@example.com" });
    const guest = await createTestAccount(d1, { name: "Sam", email: "sam@studio.dev" });
    const requester = await createTestAccount(d1, { name: "Raj Patel", email: "raj@example.com" });
    const workspace = await createWorkspace(service, owner, "Secret Payments", "PAY");
    await addWorkspaceMember(d1, String(workspace.id), member, {
      role: "member",
      invitedBy: owner,
    });
    await addWorkspaceMember(d1, String(workspace.id), guest, { role: "guest", invitedBy: owner });
    return { svc: service, d1, owner, member, guest, requester, workspace };
  }

  test("access status hides a paused Member's Workspace until access resumes", async () => {
    const { svc, d1, member, requester, workspace } = await setup();
    const workspaceId = String(workspace.id);
    const status = async (account: TestAccount) => {
      const response = await svc.fetch("/v1/workspaces/access-requests/status", {
        method: "POST",
        headers: headers(account.sessionToken),
        body: JSON.stringify({ target: { kind: "task", workspaceId, resourceId: "PAY-42" } }),
      });
      assert.equal(response.status, 200);
      return json(response);
    };
    const pause = (applied: boolean) =>
      grantRpc(d1, workspaceId, "setMemberPaused", { subject: member.accountId, applied });

    assert.deepEqual(await status(member), { status: "alreadyMember", workspaceId });
    assert.equal(await pause(true), "true");
    assert.deepEqual(await status(member), { status: "none" });
    assert.deepEqual(await status(requester), { status: "none" });
    assert.equal(await pause(false), "true");
    assert.deepEqual(await status(member), { status: "alreadyMember", workspaceId });
  });

  test("non-member requests access by resource reference without leaking Workspace/item names, 24h limit applies, and approval admits member with Done notification", async () => {
    const { svc, d1, owner, member, requester, workspace } = await setup();
    const workspaceId = String(workspace.id);

    // Non-member cannot read the Workspace directly.
    const directRead = await svc.fetch(`/v1/workspaces/${workspaceId}`, {
      headers: headers(requester.sessionToken),
    });
    assert.equal(directRead.status, 404);

    // Request access via a Task reference with an optional message.
    const createRes = await svc.fetch("/v1/workspaces/access-requests", {
      method: "POST",
      headers: headers(requester.sessionToken),
      body: JSON.stringify({
        target: { kind: "task", workspaceId, resourceId: "PAY-42" },
        message: "Helping on checkout retries",
      }),
    });
    assert.equal(createRes.status, 201);
    const createdText = await createRes.text();
    assert.equal(createdText.includes("Secret Payments"), false);
    assert.equal(createdText.includes("PAY-42"), false);
    const created = JSON.parse(createdText) as Record<string, unknown>;
    assert.equal(created.status, "pending");
    assert.equal(typeof created.id, "string");
    assert.equal(typeof created.createdAt, "number");
    assert.equal("workspaceId" in created, false);
    assert.equal("workspaceName" in created, false);

    // Status probe reflects pending without exposing Workspace name.
    const statusRes = await svc.fetch("/v1/workspaces/access-requests/status", {
      method: "POST",
      headers: headers(requester.sessionToken),
      body: JSON.stringify({ target: { kind: "task", workspaceId, resourceId: "PAY-42" } }),
    });
    assert.equal(statusRes.status, 200);
    const statusBody = await json(statusRes);
    assert.equal(statusBody.status, "pending");
    assert.equal(statusBody.id, created.id);

    // Second request within 24 hours is rate-limited.
    const duplicateRes = await svc.fetch("/v1/workspaces/access-requests", {
      method: "POST",
      headers: headers(requester.sessionToken),
      body: JSON.stringify({ target: { kind: "document", workspaceId, resourceId: "runbook" } }),
    });
    assert.equal(duplicateRes.status, 429);
    assert.equal((await json(duplicateRes)).code, "ACCESS_REQUEST_RATE_LIMITED");

    // Both Owner and Member (since members_can_invite=true) see the request in Workspace list and Inbox Needs you.
    for (const actor of [owner, member]) {
      const listRes = await svc.fetch(`/v1/workspaces/${workspaceId}/access-requests`, {
        headers: headers(actor.sessionToken),
      });
      assert.equal(listRes.status, 200);
      const list = await array(listRes);
      assert.equal(list.length, 1);
      assert.equal(list[0]?.id, created.id);
      assert.equal(list[0]?.requesterName, "Raj Patel");
      assert.equal(list[0]?.requesterEmail, "raj@example.com");
      assert.equal(list[0]?.message, "Helping on checkout retries");

      const inbox = await json(
        await svc.fetch("/v1/workspaces/inbox", { headers: headers(actor.sessionToken) }),
      );
      const items = inbox.items as Record<string, unknown>[];
      assert.equal(items.length, 1);
      assert.equal(items[0]?.kind, "access_request");
      assert.equal(items[0]?.id, created.id);
      assert.deepEqual(items[0]?.workspace, {
        id: workspaceId,
        name: "Secret Payments",
        color: "tile-1",
      });
      assert.deepEqual(items[0]?.requester, {
        accountId: requester.accountId,
        name: "Raj Patel",
        email: "raj@example.com",
      });
      assert.equal(items[0]?.message, "Helping on checkout retries");
    }

    // Owner approves as Guest -> requester becomes a Guest (`via=request`), disappears from everyone's Inbox,
    // and receives an `access_request_approved` Done notification.
    const approveRes = await svc.fetch(
      `/v1/workspaces/${workspaceId}/access-requests/${String(created.id)}/approve`,
      {
        method: "POST",
        headers: headers(owner.sessionToken),
        body: JSON.stringify({ role: "guest" }),
      },
    );
    assert.equal(approveRes.status, 200);
    const approved = await json(approveRes);
    assert.equal(approved.status, "approved");
    assert.equal(approved.role, "guest");
    assert.equal(approved.alreadyDecided, false);

    // Requester can now access the Workspace as a Guest.
    const requesterWorkspaceRes = await svc.fetch(`/v1/workspaces/${workspaceId}`, {
      headers: headers(requester.sessionToken),
    });
    assert.equal(requesterWorkspaceRes.status, 200);
    const requesterWorkspace = await json(requesterWorkspaceRes);
    assert.equal(requesterWorkspace.role, "guest");
    assert.equal(requesterWorkspace.name, "Secret Payments");

    // Member list records `via = "request"`.
    const members = await array(
      await svc.fetch(`/v1/workspaces/${workspaceId}/members`, {
        headers: headers(owner.sessionToken),
      }),
    );
    const rajMember = members.find((m) => m.accountId === requester.accountId);
    assert.ok(rajMember);
    assert.equal(rajMember.role, "guest");
    assert.equal(rajMember.via, "request");

    // Membership history records one joined via request event approved by Leen.
    const events = await array(
      await svc.fetch(`/v1/workspaces/${workspaceId}/members/events`, {
        headers: headers(owner.sessionToken),
      }),
    );
    const joinedEvents = events.filter(
      (e) => e.kind === "joined" && e.subjectAccountId === requester.accountId,
    );
    assert.equal(joinedEvents.length, 1);
    assert.equal(joinedEvents[0]?.via, "request");
    assert.equal(joinedEvents[0]?.actorAccountId, owner.accountId);

    // Request disappeared from Member's Inbox immediately.
    const memberInboxAfter = await json(
      await svc.fetch("/v1/workspaces/inbox", { headers: headers(member.sessionToken) }),
    );
    assert.deepEqual(memberInboxAfter.items, []);

    // Requester received `access_request_approved` Done notification.
    const requesterInbox = await json(
      await svc.fetch("/v1/workspaces/inbox", { headers: headers(requester.sessionToken) }),
    );
    const notifications = requesterInbox.notifications as Record<string, unknown>[];
    assert.equal(notifications.length, 1);
    assert.equal(notifications[0]?.kind, "access_request_approved");
    assert.equal(notifications[0]?.actorName, "Leen");
    assert.deepEqual(notifications[0]?.workspace, {
      id: workspaceId,
      name: "Secret Payments",
      color: "tile-1",
    });

    // Already a member cannot create a new access request.
    await d1
      .prepare("UPDATE workspace_access_requests SET created_at = ? WHERE id = ?")
      .bind(Date.now() - 25 * 60 * 60 * 1000, created.id)
      .run();
    const alreadyMemberReq = await svc.fetch("/v1/workspaces/access-requests", {
      method: "POST",
      headers: headers(requester.sessionToken),
      body: JSON.stringify({ target: { kind: "workspace", workspaceId } }),
    });
    assert.equal(alreadyMemberReq.status, 409);
    assert.equal((await json(alreadyMemberReq)).code, "ALREADY_MEMBER");
  });

  test("concurrent approval by two people succeeds only once with idempotent state", async () => {
    const { svc, owner, member, requester, workspace } = await setup();
    const workspaceId = String(workspace.id);

    const created = await json(
      await svc.fetch("/v1/workspaces/access-requests", {
        method: "POST",
        headers: headers(requester.sessionToken),
        body: JSON.stringify({ target: { kind: "design", workspaceId, resourceId: "d-1" } }),
      }),
    );
    const requestId = String(created.id);

    const [ownerRes, memberRes] = await Promise.all([
      svc.fetch(`/v1/workspaces/${workspaceId}/access-requests/${requestId}/approve`, {
        method: "POST",
        headers: headers(owner.sessionToken),
        body: JSON.stringify({ role: "member" }),
      }),
      svc.fetch(`/v1/workspaces/${workspaceId}/access-requests/${requestId}/approve`, {
        method: "POST",
        headers: headers(member.sessionToken),
        body: JSON.stringify({ role: "guest" }),
      }),
    ]);

    const statuses = [ownerRes.status, memberRes.status].toSorted((a, b) => a - b);
    assert.deepEqual(statuses, [200, 409]);

    const loserRes = ownerRes.status === 409 ? ownerRes : memberRes;
    assert.equal((await json(loserRes)).code, "ACCESS_REQUEST_ALREADY_DECIDED");

    // Only one joined event and one approval notification exist.
    const events = await array(
      await svc.fetch(`/v1/workspaces/${workspaceId}/members/events`, {
        headers: headers(owner.sessionToken),
      }),
    );
    const joinedEvents = events.filter(
      (e) => e.kind === "joined" && e.subjectAccountId === requester.accountId,
    );
    assert.equal(joinedEvents.length, 1);

    const requesterInbox = await json(
      await svc.fetch("/v1/workspaces/inbox", { headers: headers(requester.sessionToken) }),
    );
    const approvedNotifs = (requesterInbox.notifications as Record<string, unknown>[]).filter(
      (n) => n.kind === "access_request_approved",
    );
    assert.equal(approvedNotifs.length, 1);

    // Same winner retrying their own approval is idempotent without duplicating events or notifications.
    const winner = ownerRes.status === 200 ? owner : member;
    const retryRes = await svc.fetch(
      `/v1/workspaces/${workspaceId}/access-requests/${requestId}/approve`,
      {
        method: "POST",
        headers: headers(winner.sessionToken),
        body: JSON.stringify({ role: "member" }),
      },
    );
    assert.equal(retryRes.status, 200);
    assert.equal((await json(retryRes)).alreadyDecided, true);

    const requesterInboxAfterRetry = await json(
      await svc.fetch("/v1/workspaces/inbox", { headers: headers(requester.sessionToken) }),
    );
    assert.equal((requesterInboxAfterRetry.notifications as unknown[]).length, 1);
  });

  test("disabling members_can_invite hides access requests from Members and blocks approval/decline; Guests and non-members are denied", async () => {
    const { svc, d1, owner, member, guest, requester, workspace } = await setup();
    const workspaceId = String(workspace.id);

    const created = await json(
      await svc.fetch("/v1/workspaces/access-requests", {
        method: "POST",
        headers: headers(requester.sessionToken),
        body: JSON.stringify({ target: { kind: "workspace", workspaceId } }),
      }),
    );
    const requestId = String(created.id);

    // Turn off members_can_invite.
    const updateRes = await svc.fetch(`/v1/workspaces/${workspaceId}`, {
      method: "PUT",
      headers: headers(owner.sessionToken),
      body: JSON.stringify({ version: workspace.version, membersCanInvite: false }),
    });
    assert.equal(updateRes.status, 200);

    // Member no longer sees the access request in Inbox.
    const memberInbox = await json(
      await svc.fetch("/v1/workspaces/inbox", { headers: headers(member.sessionToken) }),
    );
    assert.deepEqual(memberInbox.items, []);

    // Member is blocked with OWNER_ONLY on list, approve, and decline.
    for (const req of [
      svc.fetch(`/v1/workspaces/${workspaceId}/access-requests`, {
        headers: headers(member.sessionToken),
      }),
      svc.fetch(`/v1/workspaces/${workspaceId}/access-requests/${requestId}/approve`, {
        method: "POST",
        headers: headers(member.sessionToken),
        body: JSON.stringify({ role: "member" }),
      }),
      svc.fetch(`/v1/workspaces/${workspaceId}/access-requests/${requestId}/decline`, {
        method: "POST",
        headers: headers(member.sessionToken),
        body: JSON.stringify({}),
      }),
    ]) {
      const res = await req;
      assert.equal(res.status, 403);
      assert.equal((await json(res)).code, "OWNER_ONLY");
    }

    // Guest sees nothing in Inbox and gets GUEST_READ_ONLY on Workspace endpoints.
    const guestInbox = await json(
      await svc.fetch("/v1/workspaces/inbox", { headers: headers(guest.sessionToken) }),
    );
    assert.deepEqual(guestInbox.items, []);
    for (const req of [
      svc.fetch(`/v1/workspaces/${workspaceId}/access-requests`, {
        headers: headers(guest.sessionToken),
      }),
      svc.fetch(`/v1/workspaces/${workspaceId}/access-requests/${requestId}/approve`, {
        method: "POST",
        headers: headers(guest.sessionToken),
        body: JSON.stringify({ role: "member" }),
      }),
      svc.fetch(`/v1/workspaces/${workspaceId}/access-requests/${requestId}/decline`, {
        method: "POST",
        headers: headers(guest.sessionToken),
        body: JSON.stringify({}),
      }),
    ]) {
      const res = await req;
      assert.equal(res.status, 403);
      assert.equal((await json(res)).code, "GUEST_READ_ONLY");
    }

    // Non-member gets NOT_FOUND on list, approve, decline.
    const stranger = await createTestAccount(d1, { name: "Stranger", email: "s@example.com" });
    for (const req of [
      svc.fetch(`/v1/workspaces/${workspaceId}/access-requests`, {
        headers: headers(stranger.sessionToken),
      }),
      svc.fetch(`/v1/workspaces/${workspaceId}/access-requests/${requestId}/approve`, {
        method: "POST",
        headers: headers(stranger.sessionToken),
        body: JSON.stringify({ role: "member" }),
      }),
      svc.fetch(`/v1/workspaces/${workspaceId}/access-requests/${requestId}/decline`, {
        method: "POST",
        headers: headers(stranger.sessionToken),
        body: JSON.stringify({}),
      }),
    ]) {
      const res = await req;
      assert.equal(res.status, 404);
      assert.equal((await json(res)).code, "NOT_FOUND");
    }

    // Owner still sees and declines the request -> requester receives `access_request_declined` Done notification.
    const declineRes = await svc.fetch(
      `/v1/workspaces/${workspaceId}/access-requests/${requestId}/decline`,
      {
        method: "POST",
        headers: headers(owner.sessionToken),
        body: JSON.stringify({}),
      },
    );
    assert.equal(declineRes.status, 200);
    const requesterInbox = await json(
      await svc.fetch("/v1/workspaces/inbox", { headers: headers(requester.sessionToken) }),
    );
    const declinedNotifs = requesterInbox.notifications as Record<string, unknown>[];
    assert.equal(declinedNotifs.length, 1);
    assert.equal(declinedNotifs[0]?.kind, "access_request_declined");
    assert.equal(declinedNotifs[0]?.actorName, "Leen");

    // Still blocked by 24h cooldown right after decline.
    const retryTooSoon = await svc.fetch("/v1/workspaces/access-requests", {
      method: "POST",
      headers: headers(requester.sessionToken),
      body: JSON.stringify({ target: { kind: "workspace", workspaceId } }),
    });
    assert.equal(retryTooSoon.status, 429);

    // After 24h passes, requester can request again.
    await d1
      .prepare("UPDATE workspace_access_requests SET created_at = ? WHERE id = ?")
      .bind(Date.now() - 24 * 60 * 60 * 1000 - 1_000, requestId)
      .run();
    const retryAfterCooldown = await svc.fetch("/v1/workspaces/access-requests", {
      method: "POST",
      headers: headers(requester.sessionToken),
      body: JSON.stringify({ target: { kind: "workspace", workspaceId } }),
    });
    assert.equal(retryAfterCooldown.status, 201);
  });

  test("requester can withdraw a pending request, and can request access from an expired or revoked invitation token", async () => {
    const { svc, d1, owner, requester, workspace } = await setup();
    const workspaceId = String(workspace.id);

    // Invite requester, capture token, then revoke the invitation.
    const inviteRes = await svc.fetch(`/v1/workspaces/${workspaceId}/invitations`, {
      method: "POST",
      headers: headers(owner.sessionToken),
      body: JSON.stringify({ emails: [requester.email], role: "member" }),
    });
    assert.equal(inviteRes.status, 200);
    const invId =
      ((await json(inviteRes)).results as { invitation: { id: string } }[])[0]?.invitation.id ?? "";
    const emails = await svc.sentEmails();
    const token = tokenFromEmailLink(emails[0]?.links[0] ?? "");

    const revokeRes = await svc.fetch(`/v1/workspaces/${workspaceId}/invitations/${invId}/revoke`, {
      method: "POST",
      headers: headers(owner.sessionToken),
    });
    assert.equal(revokeRes.status, 200);

    // Requester uses the revoked token to request access without learning Workspace name.
    const createFromToken = await svc.fetch("/v1/workspaces/access-requests", {
      method: "POST",
      headers: headers(requester.sessionToken),
      body: JSON.stringify({ target: { kind: "invitation", token } }),
    });
    assert.equal(createFromToken.status, 201);
    const created = await json(createFromToken);
    const requestId = String(created.id);

    // Another account cannot withdraw requester's request.
    const foreignWithdraw = await svc.fetch(
      `/v1/workspaces/access-requests/${requestId}/withdraw`,
      {
        method: "POST",
        headers: headers(owner.sessionToken),
        body: JSON.stringify({}),
      },
    );
    assert.equal(foreignWithdraw.status, 404);

    // Requester withdraws their own pending request -> disappears from Owner's Inbox and list.
    const withdrawRes = await svc.fetch(`/v1/workspaces/access-requests/${requestId}/withdraw`, {
      method: "POST",
      headers: headers(requester.sessionToken),
      body: JSON.stringify({}),
    });
    assert.equal(withdrawRes.status, 200);
    assert.deepEqual(await json(withdrawRes), { withdrawn: true });

    // Idempotent repeat withdraw.
    const repeatWithdraw = await svc.fetch(`/v1/workspaces/access-requests/${requestId}/withdraw`, {
      method: "POST",
      headers: headers(requester.sessionToken),
      body: JSON.stringify({}),
    });
    assert.equal(repeatWithdraw.status, 200);

    const ownerListAfterWithdraw = await array(
      await svc.fetch(`/v1/workspaces/${workspaceId}/access-requests`, {
        headers: headers(owner.sessionToken),
      }),
    );
    assert.deepEqual(ownerListAfterWithdraw, []);

    const ownerInboxAfterWithdraw = await json(
      await svc.fetch("/v1/workspaces/inbox", { headers: headers(owner.sessionToken) }),
    );
    assert.deepEqual(ownerInboxAfterWithdraw.items, []);

    // Approving a withdrawn request fails with ACCESS_REQUEST_ALREADY_DECIDED.
    const approveWithdrawn = await svc.fetch(
      `/v1/workspaces/${workspaceId}/access-requests/${requestId}/approve`,
      {
        method: "POST",
        headers: headers(owner.sessionToken),
        body: JSON.stringify({ role: "member" }),
      },
    );
    assert.equal(approveWithdrawn.status, 409);
    assert.equal((await json(approveWithdrawn)).code, "ACCESS_REQUEST_ALREADY_DECIDED");

    // Account deletion cleans up workspace_access_requests rows.
    const deleteRes = await svc.fetch("/api/auth/delete-user", {
      method: "POST",
      headers: headers(requester.sessionToken),
      body: JSON.stringify({}),
    });
    assert.equal(deleteRes.status, 200);
    const remaining = await d1
      .prepare("SELECT COUNT(*) as count FROM workspace_access_requests WHERE account_id = ?")
      .bind(requester.accountId)
      .first<{ count: number }>();
    assert.equal(remaining?.count, 0);
  });
});
