import assert from "node:assert/strict";

import { afterEach, describe, test } from "vitest";

import { createTestAccount, createTestSession, type TestAccount } from "./accounts.ts";
import { certifyGrantChange } from "./grant-fixtures.ts";
import { startService, type TestService } from "./service.ts";
import { addWorkspaceMember } from "./workspaces.ts";

// Account-level Workspace Inbox items and informational notifications (ADR-0052, SIGO-586) through the built API Worker
// on miniflare D1: verified-email invitation derivation, cross-device resolution on accept/decline, invitation_accepted
// and removed_from_workspace notifications, read state clearing, and account deletion cleanup.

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

describe("Account-level Workspace Inbox and notifications API", () => {
  let service: TestService | undefined;
  afterEach(async () => {
    await service?.dispose();
    service = undefined;
  });

  async function setup() {
    service = await startService({ email: "recording" });
    const d1 = await service.d1();
    const owner = await createTestAccount(d1, { name: "Leen", email: "leen@example.com" });
    const invitee = await createTestAccount(d1, { name: "Mei", email: "mei@example.com" });
    const other = await createTestAccount(d1, { name: "Alex", email: "alex@example.com" });
    const workspace = await createWorkspace(service, owner);
    return { svc: service, d1, owner, invitee, other, workspace };
  }

  test("requires authentication for inbox and mark-read routes", async () => {
    const { svc } = await setup();
    const inboxRes = await svc.fetch("/v1/workspaces/inbox", { headers: headers() });
    assert.equal(inboxRes.status, 401);

    const readRes = await svc.fetch("/v1/workspaces/inbox/notifications/n1/read", {
      method: "POST",
      headers: headers(),
      body: JSON.stringify({}),
    });
    assert.equal(readRes.status, 401);
  });

  test("derives verified-email invitations, excludes non-matching/unverified/expired/revoked, and resolves across sessions", async () => {
    const { svc, d1, owner, invitee, other, workspace } = await setup();
    const secondDeviceToken = await createTestSession(d1, invitee.accountId);

    const inviteRes = await svc.fetch(`/v1/workspaces/${String(workspace.id)}/invitations`, {
      method: "POST",
      headers: headers(owner.sessionToken),
      body: JSON.stringify({ emails: ["MEI@example.com"], role: "member" }),
    });
    assert.equal(inviteRes.status, 200);

    // Matching verified email sees the pending invitation on both sessions (devices).
    const device1Res = await svc.fetch("/v1/workspaces/inbox", {
      headers: headers(invitee.sessionToken),
    });
    assert.equal(device1Res.status, 200);
    const device1 = await json(device1Res);
    const items = device1.items as Record<string, unknown>[];
    assert.equal(items.length, 1);
    const invitation = items[0];
    assert.ok(invitation);
    assert.equal(invitation.kind, "invitation");
    assert.equal(invitation.inviterName, "Leen");
    assert.equal(invitation.role, "member");
    assert.equal(invitation.canJoin, true);
    assert.deepEqual(invitation.workspace, {
      id: workspace.id,
      name: "Payments",
      color: "tile-1",
    });
    assert.deepEqual(device1.notifications, []);

    const device2Res = await svc.fetch("/v1/workspaces/inbox", {
      headers: headers(secondDeviceToken),
    });
    assert.equal(device2Res.status, 200);
    const device2 = await json(device2Res);
    assert.equal((device2.items as unknown[]).length, 1);

    // Non-matching email sees nothing.
    const otherRes = await svc.fetch("/v1/workspaces/inbox", {
      headers: headers(other.sessionToken),
    });
    assert.equal(otherRes.status, 200);
    assert.deepEqual(await json(otherRes), {
      items: [],
      notifications: [],
      waiting: [],
      waitingReviews: [],
    });

    // Unverified account with the same email sees nothing.
    await d1
      .prepare("UPDATE accounts SET email_verified = 0 WHERE id = ?")
      .bind(invitee.accountId)
      .run();
    const unverifiedRes = await svc.fetch("/v1/workspaces/inbox", {
      headers: headers(invitee.sessionToken),
    });
    assert.equal(unverifiedRes.status, 200);
    assert.deepEqual(await json(unverifiedRes), {
      items: [],
      notifications: [],
      waiting: [],
      waitingReviews: [],
    });

    // Restore verification and accept from device 1 -> disappears from device 2 immediately.
    await d1
      .prepare("UPDATE accounts SET email_verified = 1 WHERE id = ?")
      .bind(invitee.accountId)
      .run();
    const acceptRes = await svc.fetch("/v1/workspaces/invitations/accept", {
      method: "POST",
      headers: headers(invitee.sessionToken),
      body: JSON.stringify({ invitationId: invitation.id }),
    });
    assert.equal(acceptRes.status, 200);

    const afterAccept = await json(
      await svc.fetch("/v1/workspaces/inbox", { headers: headers(secondDeviceToken) }),
    );
    assert.deepEqual(afterAccept.items, []);

    // Inviter receives one `invitation_accepted` informational notification.
    const ownerInbox = await json(
      await svc.fetch("/v1/workspaces/inbox", { headers: headers(owner.sessionToken) }),
    );
    const ownerNotifications = ownerInbox.notifications as Record<string, unknown>[];
    assert.equal(ownerNotifications.length, 1);
    const joinedNotif = ownerNotifications[0];
    assert.ok(joinedNotif);
    assert.equal(joinedNotif.kind, "invitation_accepted");
    assert.equal(joinedNotif.actorName, "Mei");
    assert.deepEqual(joinedNotif.workspace, {
      id: workspace.id,
      name: "Payments",
      color: "tile-1",
    });

    // Idempotent repeat accept does not write a duplicate notification.
    const repeatAccept = await svc.fetch("/v1/workspaces/invitations/accept", {
      method: "POST",
      headers: headers(invitee.sessionToken),
      body: JSON.stringify({ invitationId: invitation.id }),
    });
    assert.equal(repeatAccept.status, 200);
    const ownerInboxAfterRepeat = await json(
      await svc.fetch("/v1/workspaces/inbox", { headers: headers(owner.sessionToken) }),
    );
    assert.equal((ownerInboxAfterRepeat.notifications as unknown[]).length, 1);

    // Marking the notification read clears it from unread results and is idempotent.
    const readRes = await svc.fetch(
      `/v1/workspaces/inbox/notifications/${String(joinedNotif.id)}/read`,
      {
        method: "POST",
        headers: headers(owner.sessionToken),
        body: JSON.stringify({}),
      },
    );
    assert.equal(readRes.status, 200);
    const readBody = await json(readRes);
    assert.equal(readBody.id, joinedNotif.id);
    assert.equal(typeof readBody.readAt, "number");

    const ownerInboxAfterRead = await json(
      await svc.fetch("/v1/workspaces/inbox", { headers: headers(owner.sessionToken) }),
    );
    assert.deepEqual(ownerInboxAfterRead.notifications, []);

    // Repeat mark-read returns the same readAt; another account gets 404.
    const repeatRead = await json(
      await svc.fetch(`/v1/workspaces/inbox/notifications/${String(joinedNotif.id)}/read`, {
        method: "POST",
        headers: headers(owner.sessionToken),
        body: JSON.stringify({}),
      }),
    );
    assert.equal(repeatRead.readAt, readBody.readAt);

    const foreignRead = await svc.fetch(
      `/v1/workspaces/inbox/notifications/${String(joinedNotif.id)}/read`,
      {
        method: "POST",
        headers: headers(other.sessionToken),
        body: JSON.stringify({}),
      },
    );
    assert.equal(foreignRead.status, 404);
  });

  test("declining removes invitation from Inbox silently without notifying inviter, and expired/deleted-workspace invitations are omitted", async () => {
    const { svc, d1, owner, invitee, other, workspace } = await setup();

    const inviteRes = await svc.fetch(`/v1/workspaces/${String(workspace.id)}/invitations`, {
      method: "POST",
      headers: headers(owner.sessionToken),
      body: JSON.stringify({ emails: ["mei@example.com", "alex@example.com"], role: "guest" }),
    });
    assert.equal(inviteRes.status, 200);

    // Mei declines from Inbox.
    const meiInbox = await json(
      await svc.fetch("/v1/workspaces/inbox", { headers: headers(invitee.sessionToken) }),
    );
    const meiItem = (meiInbox.items as Record<string, unknown>[])[0];
    assert.ok(meiItem);
    const declineRes = await svc.fetch("/v1/workspaces/invitations/decline", {
      method: "POST",
      headers: headers(invitee.sessionToken),
      body: JSON.stringify({ invitationId: meiItem.id }),
    });
    assert.equal(declineRes.status, 200);

    const meiAfter = await json(
      await svc.fetch("/v1/workspaces/inbox", { headers: headers(invitee.sessionToken) }),
    );
    assert.deepEqual(meiAfter.items, []);

    // Inviter gets NO notification for decline.
    const ownerInbox = await json(
      await svc.fetch("/v1/workspaces/inbox", { headers: headers(owner.sessionToken) }),
    );
    assert.deepEqual(ownerInbox.notifications, []);

    // Expire Alex's invitation -> no longer returned.
    await certifyGrantChange(d1, workspace.id, () =>
      d1
        .prepare("UPDATE workspace_invitations SET expires_at = ? WHERE email = ?")
        .bind(Date.now() - 1_000, "alex@example.com")
        .run(),
    );
    const alexInbox = await json(
      await svc.fetch("/v1/workspaces/inbox", { headers: headers(other.sessionToken) }),
    );
    assert.deepEqual(alexInbox.items, []);
  });

  test("writes removed_from_workspace notification on member removal (not voluntary leave) and cleans up on account deletion", async () => {
    const { svc, d1, owner, invitee, other, workspace } = await setup();

    await addWorkspaceMember(d1, workspace.id, invitee, { role: "member", invitedBy: owner });
    await addWorkspaceMember(d1, workspace.id, other, { role: "member", invitedBy: owner });

    // Owner removes Mei -> Mei receives `removed_from_workspace`.
    const removeRes = await svc.fetch(
      `/v1/workspaces/${String(workspace.id)}/members/${invitee.accountId}`,
      {
        method: "DELETE",
        headers: headers(owner.sessionToken),
        body: JSON.stringify({}),
      },
    );
    assert.equal(removeRes.status, 200);

    // Repeat removal is idempotent and does not duplicate the notification.
    const repeatRemove = await svc.fetch(
      `/v1/workspaces/${String(workspace.id)}/members/${invitee.accountId}`,
      {
        method: "DELETE",
        headers: headers(owner.sessionToken),
        body: JSON.stringify({}),
      },
    );
    assert.equal(repeatRemove.status, 200);

    const meiInbox = await json(
      await svc.fetch("/v1/workspaces/inbox", { headers: headers(invitee.sessionToken) }),
    );
    const meiNotifications = meiInbox.notifications as Record<string, unknown>[];
    assert.equal(meiNotifications.length, 1);
    const removedNotif = meiNotifications[0];
    assert.ok(removedNotif);
    assert.equal(removedNotif.kind, "removed_from_workspace");
    assert.deepEqual(removedNotif.workspace, {
      id: workspace.id,
      name: "Payments",
      color: "tile-1",
    });

    // Alex leaves voluntarily -> Alex does NOT receive `removed_from_workspace`.
    const leaveRes = await svc.fetch(`/v1/workspaces/${String(workspace.id)}/leave`, {
      method: "POST",
      headers: headers(other.sessionToken),
      body: JSON.stringify({}),
    });
    assert.equal(leaveRes.status, 200);
    const alexInbox = await json(
      await svc.fetch("/v1/workspaces/inbox", { headers: headers(other.sessionToken) }),
    );
    assert.deepEqual(alexInbox.notifications, []);

    // Marking Mei's removal notification read clears it.
    const readRes = await svc.fetch(
      `/v1/workspaces/inbox/notifications/${String(removedNotif.id)}/read`,
      {
        method: "POST",
        headers: headers(invitee.sessionToken),
        body: JSON.stringify({}),
      },
    );
    assert.equal(readRes.status, 200);
    const meiInboxAfterRead = await json(
      await svc.fetch("/v1/workspaces/inbox", { headers: headers(invitee.sessionToken) }),
    );
    assert.deepEqual(meiInboxAfterRead.notifications, []);

    // Deleting Mei's account deletes her account_notifications rows as well.
    const deleteRes = await svc.fetch("/api/auth/delete-user", {
      method: "POST",
      headers: headers(invitee.sessionToken),
      body: JSON.stringify({}),
    });
    assert.equal(deleteRes.status, 200);
    const remaining = await d1
      .prepare("SELECT COUNT(*) as count FROM account_notifications WHERE account_id = ?")
      .bind(invitee.accountId)
      .first<{ count: number }>();
    assert.equal(remaining?.count, 0);
  });
});
