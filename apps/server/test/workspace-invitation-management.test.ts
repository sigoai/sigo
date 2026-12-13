import assert from "node:assert/strict";

import { afterEach, describe, test } from "vitest";

import { startService, type TestService } from "./service.ts";
import { addWorkspaceMember } from "./workspaces.ts";
import {
  array,
  createInvitationFixture,
  headers,
  json,
  tokenFromEmailLink,
} from "./workspace-invitations-helpers.ts";

describe("Workspace invitation management API", () => {
  let service: TestService | undefined;
  afterEach(async () => {
    await service?.dispose();
    service = undefined;
  });

  async function setup() {
    service = await startService({ email: "recording" });
    return createInvitationFixture(service);
  }

  test("member removal and leave report pending invitations in impact and atomically revoke invitations the departing member sent", async () => {
    const { svc, d1, owner, member, other, workspace } = await setup();
    await addWorkspaceMember(d1, workspace.id, member, { invitedBy: owner, role: "member" });
    await addWorkspaceMember(d1, workspace.id, other, { invitedBy: owner, role: "member" });

    // Owner sends one invitation; member sends two; other sends one.
    await svc.fetch(`/v1/workspaces/${String(workspace.id)}/invitations`, {
      method: "POST",
      headers: headers(owner.sessionToken),
      body: JSON.stringify({ emails: ["owner-guest@example.com"], role: "guest" }),
    });
    await svc.fetch(`/v1/workspaces/${String(workspace.id)}/invitations`, {
      method: "POST",
      headers: headers(member.sessionToken),
      body: JSON.stringify({ emails: ["m1@example.com", "m2@example.com"], role: "member" }),
    });
    await svc.fetch(`/v1/workspaces/${String(workspace.id)}/invitations`, {
      method: "POST",
      headers: headers(other.sessionToken),
      body: JSON.stringify({ emails: ["o1@example.com"], role: "member" }),
    });

    const emails = await svc.sentEmails();
    const ownerToken = tokenFromEmailLink(emails[0]?.links[0] ?? "");
    const memberToken1 = tokenFromEmailLink(emails[1]?.links[0] ?? "");
    const otherToken = tokenFromEmailLink(emails[3]?.links[0] ?? "");

    // Impact counts only pending non-expired invitations sent by the departing member.
    const memberImpact = await json(
      await svc.fetch(`/v1/workspaces/${String(workspace.id)}/members/${member.accountId}/impact`, {
        headers: headers(owner.sessionToken),
      }),
    );
    assert.equal(memberImpact.pendingInvitations, 2);

    // Owner removes `member`: both invitations sent by `member` are atomically revoked; Owner's stays valid.
    const removed = await svc.fetch(
      `/v1/workspaces/${String(workspace.id)}/members/${member.accountId}`,
      {
        method: "DELETE",
        headers: headers(owner.sessionToken),
        body: JSON.stringify({}),
      },
    );
    assert.equal(removed.status, 200);

    assert.equal(
      (
        await json(
          await svc.fetch("/v1/workspaces/invitations/preview", {
            method: "POST",
            headers: headers(),
            body: JSON.stringify({ token: memberToken1 }),
          }),
        )
      ).status,
      "revoked",
    );
    assert.equal(
      (
        await json(
          await svc.fetch("/v1/workspaces/invitations/preview", {
            method: "POST",
            headers: headers(),
            body: JSON.stringify({ token: ownerToken }),
          }),
        )
      ).status,
      "pending",
    );

    // `other` leaves voluntarily: their pending invitation is atomically revoked too.
    const left = await svc.fetch(`/v1/workspaces/${String(workspace.id)}/leave`, {
      method: "POST",
      headers: headers(other.sessionToken),
    });
    assert.equal(left.status, 200);
    assert.equal(
      (
        await json(
          await svc.fetch("/v1/workspaces/invitations/preview", {
            method: "POST",
            headers: headers(),
            body: JSON.stringify({ token: otherToken }),
          }),
        )
      ).status,
      "revoked",
    );

    const remaining = await array(
      await svc.fetch(`/v1/workspaces/${String(workspace.id)}/invitations`, {
        headers: headers(owner.sessionToken),
      }),
    );
    assert.deepEqual(
      remaining.map((item) => item.email),
      ["owner-guest@example.com"],
    );
  });

  test("Member inviting an email with an active Owner invitation cannot hijack, overwrite, or revoke it", async () => {
    const { svc, d1, owner, member, invitee, workspace } = await setup();
    await addWorkspaceMember(d1, workspace.id, member, { invitedBy: owner, role: "member" });

    // Owner invites Dana as a Member.
    const ownerCreate = await json(
      await svc.fetch(`/v1/workspaces/${String(workspace.id)}/invitations`, {
        method: "POST",
        headers: headers(owner.sessionToken),
        body: JSON.stringify({ emails: [invitee.email], role: "member" }),
      }),
    );
    const ownerInvId =
      (ownerCreate.results as { invitation: { id: string } }[])[0]?.invitation.id ?? "";
    assert.ok(ownerInvId);
    const emailsBefore = await svc.sentEmails();
    assert.equal(emailsBefore.length, 1);
    const ownerToken = tokenFromEmailLink(emailsBefore[0]?.links[0] ?? "");
    const beforeRow = await d1
      .prepare(
        "SELECT invited_by, role, token_hash, expires_at FROM workspace_invitations WHERE id = ?",
      )
      .bind(ownerInvId)
      .first<{ invited_by: string; role: string; token_hash: string; expires_at: number }>();
    assert.ok(beforeRow);

    // Member (with members_can_invite = 1) tries to invite the same email with a downgraded role.
    const memberTryRes = await svc.fetch(`/v1/workspaces/${String(workspace.id)}/invitations`, {
      method: "POST",
      headers: headers(member.sessionToken),
      body: JSON.stringify({ emails: [invitee.email], role: "guest" }),
    });
    assert.equal(memberTryRes.status, 200);
    const memberResults = (await json(memberTryRes)).results as Record<string, unknown>[];
    assert.deepEqual(memberResults, [
      { email: invitee.email, status: "sent", needsUpgrade: false },
    ]);

    // No email was sent, and the original Owner invitation row is completely untouched.
    assert.equal((await svc.sentEmails()).length, 1);
    const afterRow = await d1
      .prepare(
        "SELECT invited_by, role, token_hash, expires_at FROM workspace_invitations WHERE id = ?",
      )
      .bind(ownerInvId)
      .first<{ invited_by: string; role: string; token_hash: string; expires_at: number }>();
    assert.deepEqual(afterRow, beforeRow);

    // Member still cannot see or revoke Owner's invitation.
    const memberList = await array(
      await svc.fetch(`/v1/workspaces/${String(workspace.id)}/invitations`, {
        headers: headers(member.sessionToken),
      }),
    );
    assert.deepEqual(memberList, []);

    const revokeDenied = await svc.fetch(
      `/v1/workspaces/${String(workspace.id)}/invitations/${ownerInvId}/revoke`,
      { method: "POST", headers: headers(member.sessionToken) },
    );
    assert.equal(revokeDenied.status, 403);
    assert.equal((await json(revokeDenied)).code, "OWNER_ONLY");

    // Original email link still previews and admits Dana as Member (not Guest).
    const acceptRes = await svc.fetch("/v1/workspaces/invitations/accept", {
      method: "POST",
      headers: headers(invitee.sessionToken),
      body: JSON.stringify({ token: ownerToken }),
    });
    assert.equal(acceptRes.status, 200);
    assert.equal(((await json(acceptRes)).workspace as Record<string, unknown>).role, "member");
  });

  test("rolls back token rotation and surfaces failure when email delivery fails or is rate-limited on resend", async () => {
    const { svc, d1, owner, invitee, workspace } = await setup();

    const created = await json(
      await svc.fetch(`/v1/workspaces/${String(workspace.id)}/invitations`, {
        method: "POST",
        headers: headers(owner.sessionToken),
        body: JSON.stringify({ emails: [invitee.email], role: "member" }),
      }),
    );
    const invId = (created.results as { invitation: { id: string } }[])[0]?.invitation.id ?? "";
    const emails = await svc.sentEmails();
    const originalToken = tokenFromEmailLink(emails[0]?.links[0] ?? "");
    const originalRow = await d1
      .prepare(
        "SELECT role, token_hash, expires_at, created_at FROM workspace_invitations WHERE id = ?",
      )
      .bind(invId)
      .first<{ role: string; token_hash: string; expires_at: number; created_at: number }>();
    assert.ok(originalRow);
    const eventCountBefore = await d1
      .prepare(
        "SELECT count(*) AS c FROM workspace_member_events WHERE workspace_id = ? AND kind = 'invited'",
      )
      .bind(workspace.id)
      .first<{ c: number }>();

    // 1) Provider failure on invitations.resend returns 502 INVITATION_DELIVERY_FAILED and keeps old token valid.
    await svc.setEmailDelivery("failed");
    const resendFailed = await svc.fetch(
      `/v1/workspaces/${String(workspace.id)}/invitations/${invId}/resend`,
      { method: "POST", headers: headers(owner.sessionToken) },
    );
    assert.equal(resendFailed.status, 502);
    assert.equal((await json(resendFailed)).code, "INVITATION_DELIVERY_FAILED");

    assert.deepEqual(
      await d1
        .prepare(
          "SELECT role, token_hash, expires_at, created_at FROM workspace_invitations WHERE id = ?",
        )
        .bind(invId)
        .first(),
      originalRow,
    );
    assert.equal(
      (
        await d1
          .prepare(
            "SELECT count(*) AS c FROM workspace_member_events WHERE workspace_id = ? AND kind = 'invited'",
          )
          .bind(workspace.id)
          .first<{ c: number }>()
      )?.c,
      eventCountBefore?.c,
    );

    // 2) Provider failure on createInvitations (resent path) rolls back role & token_hash and reports failed.
    const reinviteFailed = await svc.fetch(`/v1/workspaces/${String(workspace.id)}/invitations`, {
      method: "POST",
      headers: headers(owner.sessionToken),
      body: JSON.stringify({ emails: [invitee.email], role: "guest" }),
    });
    assert.equal(reinviteFailed.status, 200);
    assert.deepEqual((await json(reinviteFailed)).results, [
      { email: invitee.email, status: "failed", needsUpgrade: false },
    ]);
    assert.deepEqual(
      await d1
        .prepare(
          "SELECT role, token_hash, expires_at, created_at FROM workspace_invitations WHERE id = ?",
        )
        .bind(invId)
        .first(),
      originalRow,
    );

    // 3) Provider rate_limited on both resend and createInvitations (resent path) also rolls back cleanly.
    await svc.setEmailDelivery("rate_limited");
    const resendRateLimited = await svc.fetch(
      `/v1/workspaces/${String(workspace.id)}/invitations/${invId}/resend`,
      { method: "POST", headers: headers(owner.sessionToken) },
    );
    assert.equal(resendRateLimited.status, 429);
    assert.equal((await json(resendRateLimited)).code, "INVITATION_RATE_LIMITED");

    const reinviteRateLimited = await svc.fetch(
      `/v1/workspaces/${String(workspace.id)}/invitations`,
      {
        method: "POST",
        headers: headers(owner.sessionToken),
        body: JSON.stringify({ emails: [invitee.email], role: "guest" }),
      },
    );
    assert.equal(reinviteRateLimited.status, 200);
    assert.deepEqual((await json(reinviteRateLimited)).results, [
      { email: invitee.email, status: "rateLimited" },
    ]);
    assert.deepEqual(
      await d1
        .prepare(
          "SELECT role, token_hash, expires_at, created_at FROM workspace_invitations WHERE id = ?",
        )
        .bind(invId)
        .first(),
      originalRow,
    );

    // Original email link remains valid and admits Dana as Member.
    const previewRes = await json(
      await svc.fetch("/v1/workspaces/invitations/preview", {
        method: "POST",
        headers: headers(),
        body: JSON.stringify({ token: originalToken }),
      }),
    );
    assert.equal(previewRes.status, "pending");
    assert.equal(previewRes.role, "member");

    const acceptRes = await svc.fetch("/v1/workspaces/invitations/accept", {
      method: "POST",
      headers: headers(invitee.sessionToken),
      body: JSON.stringify({ token: originalToken }),
    });
    assert.equal(acceptRes.status, 200);
    assert.equal(((await json(acceptRes)).workspace as Record<string, unknown>).role, "member");
  });
});
