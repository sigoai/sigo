import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";

import { afterEach, describe, test } from "vitest";

import { createTestAccount, type TestAccount } from "./accounts.ts";
import { startService, type TestService } from "./service.ts";
import { addWorkspaceMember } from "./workspaces.ts";

// Workspace email invitations (ADR-0052, SIGO-583) through the built API Worker on miniflare D1 with the recording
// EmailSender: create, list, resend, revoke, public preview, accept (by token and by verified email), decline,
// permission matrix, idempotency, and operational abuse caps.

const WEB = "https://web.test";
const DAY_MS = 24 * 60 * 60 * 1000;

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
    assert.ok(item && typeof item === "object");
    return Object.fromEntries(Object.entries(item));
  });
}

function tokenFromEmailLink(link: string): string {
  const parsed = new URL(link);
  const match = /^\/join\/([^/?#]+)$/.exec(parsed.pathname);
  assert.ok(match?.[1], `Expected /join/<token> link, got ${link}`);
  return decodeURIComponent(match[1]);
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
    body: JSON.stringify({ name, key, color: "tile-1" }),
  });
  assert.equal(response.status, 201);
  return json(response);
}

describe("Workspace email invitations API", () => {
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
    const invitee = await createTestAccount(d1, { name: "Dana", email: "dana@example.com" });
    const other = await createTestAccount(d1, { name: "Alex", email: "alex@relay.icloud.com" });
    const workspace = await createWorkspace(service, owner);
    return { svc: service, d1, owner, member, guest, invitee, other, workspace };
  }

  test("records invitation email with secret token, previews without sign-in, and admits member via invitation", async () => {
    const { svc, d1, owner, invitee, workspace } = await setup();

    const createdRes = await svc.fetch(`/v1/workspaces/${String(workspace.id)}/invitations`, {
      method: "POST",
      headers: headers(owner.sessionToken),
      body: JSON.stringify({
        emails: ["DANA@example.com", "leen@example.com", "not-an-email"],
        role: "member",
      }),
    });
    assert.equal(createdRes.status, 200);
    const created = await json(createdRes);
    const results = created.results as Record<string, unknown>[];
    assert.equal(results.length, 3);
    assert.equal(results[0]?.email, "dana@example.com");
    assert.equal(results[0]?.status, "sent");
    assert.deepEqual(results[1], { email: "leen@example.com", status: "alreadyMember" });
    assert.deepEqual(results[2], { email: "not-an-email", status: "invalidEmail" });

    // Extract secret token from recorded email and verify DB stores only its SHA-256 digest.
    const emails = await svc.sentEmails();
    assert.equal(emails.length, 1);
    const sent = emails[0];
    assert.ok(sent);
    assert.equal(sent.to, "dana@example.com");
    assert.match(sent.subject, /Leen invited you to join Payments/);
    assert.ok(sent.html.includes("Join Payments"));
    assert.ok(sent.html.includes("Member"));
    const joinLink = sent.links[0];
    assert.ok(joinLink);
    const token = tokenFromEmailLink(joinLink);
    const expectedHash = createHash("sha256").update(token).digest("hex");
    const dbRow = await d1
      .prepare(
        "SELECT token_hash, status, email, role FROM workspace_invitations WHERE workspace_id = ?",
      )
      .bind(workspace.id)
      .first();
    assert.deepEqual(dbRow, {
      token_hash: expectedHash,
      status: "pending",
      email: "dana@example.com",
      role: "member",
    });

    // Public preview works without Authorization and hides member emails.
    const previewRes = await svc.fetch("/v1/workspaces/invitations/preview", {
      method: "POST",
      headers: headers(),
      body: JSON.stringify({ token }),
    });
    assert.equal(previewRes.status, 200);
    const preview = await json(previewRes);
    assert.equal(preview.status, "pending");
    assert.equal(preview.inviterName, "Leen");
    assert.equal(preview.role, "member");
    assert.equal(preview.invitedEmail, "dana@example.com");
    assert.deepEqual(preview.workspace, {
      id: workspace.id,
      name: "Payments",
      color: "tile-1",
      memberCount: 1,
    });
    assert.deepEqual(preview.members, [{ name: "Leen" }]);
    assert.equal("viewer" in preview, false);

    // Invitee accepts using the token and joins with via = 'invitation'.
    const acceptRes = await svc.fetch("/v1/workspaces/invitations/accept", {
      method: "POST",
      headers: headers(invitee.sessionToken),
      body: JSON.stringify({ token }),
    });
    assert.equal(acceptRes.status, 200);
    const accepted = await json(acceptRes);
    assert.equal(accepted.alreadyMember, false);
    assert.deepEqual(accepted.workspace, {
      ...workspace,
      role: "member",
      memberCount: 2,
      canInvite: true,
    });

    const members = await array(
      await svc.fetch(`/v1/workspaces/${String(workspace.id)}/members`, {
        headers: headers(owner.sessionToken),
      }),
    );
    assert.equal(members.length, 2);
    assert.deepEqual(
      members.map((m) => [m.name, m.role, m.via]),
      [
        ["Leen", "owner", "created"],
        ["Dana", "member", "invitation"],
      ],
    );

    const events = await d1
      .prepare(
        "SELECT kind, actor_account_id, subject_account_id, role, via FROM workspace_member_events WHERE workspace_id = ? AND kind = 'joined' ORDER BY created_at ASC",
      )
      .bind(workspace.id)
      .all();
    assert.equal(events.results.length, 2);
    assert.deepEqual(events.results[1], {
      kind: "joined",
      actor_account_id: owner.accountId,
      subject_account_id: invitee.accountId,
      role: "member",
      via: "invitation",
    });
  });

  test("accepts by verified email without token, rejects unverified/mismatched without token, and accepts mismatched with token", async () => {
    const { svc, d1, owner, invitee, other, workspace } = await setup();

    // 1) Matching verified email accepts by invitationId without needing the secret token.
    const create1 = await json(
      await svc.fetch(`/v1/workspaces/${String(workspace.id)}/invitations`, {
        method: "POST",
        headers: headers(owner.sessionToken),
        body: JSON.stringify({ emails: [invitee.email], role: "guest" }),
      }),
    );
    const inv1 = (create1.results as { invitation: { id: string } }[])[0]?.invitation;
    assert.ok(inv1);

    // Mismatched account cannot accept by invitationId without token.
    const deniedOther = await svc.fetch("/v1/workspaces/invitations/accept", {
      method: "POST",
      headers: headers(other.sessionToken),
      body: JSON.stringify({ invitationId: inv1.id }),
    });
    assert.equal(deniedOther.status, 404);
    assert.equal((await json(deniedOther)).code, "NOT_FOUND");

    // Unverified matching email also cannot accept by invitationId without token.
    await d1
      .prepare("UPDATE accounts SET email_verified = 0 WHERE id = ?")
      .bind(invitee.accountId)
      .run();
    const deniedUnverified = await svc.fetch("/v1/workspaces/invitations/accept", {
      method: "POST",
      headers: headers(invitee.sessionToken),
      body: JSON.stringify({ invitationId: inv1.id }),
    });
    assert.equal(deniedUnverified.status, 404);

    // Restoring email_verified = 1 allows accepting by invitationId without token.
    await d1
      .prepare("UPDATE accounts SET email_verified = 1 WHERE id = ?")
      .bind(invitee.accountId)
      .run();
    const okEmailMatch = await svc.fetch("/v1/workspaces/invitations/accept", {
      method: "POST",
      headers: headers(invitee.sessionToken),
      body: JSON.stringify({ invitationId: inv1.id }),
    });
    assert.equal(okEmailMatch.status, 200);
    const accepted1 = await json(okEmailMatch);
    assert.equal((accepted1.workspace as Record<string, unknown>).role, "guest");

    // 2) Account with a different email (e.g., Apple private relay) accepts by possessing the emailed secret token.
    await svc.fetch(`/v1/workspaces/${String(workspace.id)}/invitations`, {
      method: "POST",
      headers: headers(owner.sessionToken),
      body: JSON.stringify({ emails: ["personal@example.com"], role: "member" }),
    });
    const emails = await svc.sentEmails();
    const token2 = tokenFromEmailLink(emails[1]?.links[0] ?? "");

    // Preview while signed in as `other` flags emailMatches = false.
    const previewOther = await json(
      await svc.fetch("/v1/workspaces/invitations/preview", {
        method: "POST",
        headers: headers(other.sessionToken),
        body: JSON.stringify({ token: token2 }),
      }),
    );
    assert.equal(previewOther.status, "pending");
    assert.deepEqual(previewOther.viewer, {
      email: other.email,
      name: other.name,
      alreadyMember: false,
      emailMatches: false,
      canJoin: true,
    });

    const okToken = await svc.fetch("/v1/workspaces/invitations/accept", {
      method: "POST",
      headers: headers(other.sessionToken),
      body: JSON.stringify({ token: token2 }),
    });
    assert.equal(okToken.status, 200);
    assert.equal(((await json(okToken)).workspace as Record<string, unknown>).memberCount, 3);
  });

  test("enforces single pending row per email, token rotation on resend, expiry, revocation, and accept idempotency", async () => {
    const { svc, d1, owner, invitee, other, workspace } = await setup();

    // Creating twice for the same email updates the single pending row and rotates the token.
    const first = await json(
      await svc.fetch(`/v1/workspaces/${String(workspace.id)}/invitations`, {
        method: "POST",
        headers: headers(owner.sessionToken),
        body: JSON.stringify({ emails: ["dana@example.com"], role: "guest" }),
      }),
    );
    const firstId = (first.results as { invitation: { id: string } }[])[0]?.invitation.id ?? "";
    const second = await json(
      await svc.fetch(`/v1/workspaces/${String(workspace.id)}/invitations`, {
        method: "POST",
        headers: headers(owner.sessionToken),
        body: JSON.stringify({ emails: ["dana@example.com"], role: "member" }),
      }),
    );
    const secondItem = (second.results as Record<string, unknown>[])[0];
    assert.equal(secondItem?.resent, true);
    assert.equal((secondItem?.invitation as Record<string, unknown>).id, firstId);
    assert.equal((secondItem?.invitation as Record<string, unknown>).role, "member");

    const pendingCount = await d1
      .prepare(
        "SELECT count(*) as c FROM workspace_invitations WHERE workspace_id = ? AND status = 'pending'",
      )
      .bind(workspace.id)
      .first<{ c: number }>();
    assert.equal(pendingCount?.c, 1);

    const emailsAfterReinvite = await svc.sentEmails();
    const oldToken = tokenFromEmailLink(emailsAfterReinvite[0]?.links[0] ?? "");
    const currentToken = tokenFromEmailLink(emailsAfterReinvite[1]?.links[0] ?? "");
    assert.notEqual(oldToken, currentToken);

    // Old token is invalidated by rotation.
    const oldPreview = await json(
      await svc.fetch("/v1/workspaces/invitations/preview", {
        method: "POST",
        headers: headers(),
        body: JSON.stringify({ token: oldToken }),
      }),
    );
    assert.equal(oldPreview.status, "revoked");

    // Backdating expires_at past now makes it expired (derived, not stored as status).
    await d1
      .prepare("UPDATE workspace_invitations SET expires_at = ? WHERE id = ?")
      .bind(Date.now() - 1_000, firstId)
      .run();

    // Expired invitations are excluded from pending list.
    const listedWhileExpired = await array(
      await svc.fetch(`/v1/workspaces/${String(workspace.id)}/invitations`, {
        headers: headers(owner.sessionToken),
      }),
    );
    assert.equal(listedWhileExpired.length, 0);

    // Preview shows expired with inviterName and no Workspace name; accept fails with INVITATION_EXPIRED.
    const expiredPreview = await json(
      await svc.fetch("/v1/workspaces/invitations/preview", {
        method: "POST",
        headers: headers(),
        body: JSON.stringify({ token: currentToken }),
      }),
    );
    assert.deepEqual(expiredPreview, { status: "expired", inviterName: "Leen" });

    const expiredAccept = await svc.fetch("/v1/workspaces/invitations/accept", {
      method: "POST",
      headers: headers(invitee.sessionToken),
      body: JSON.stringify({ token: currentToken }),
    });
    assert.equal(expiredAccept.status, 410);
    assert.equal((await json(expiredAccept)).code, "INVITATION_EXPIRED");

    // Resend rotates token and extends expires_at by 7 days.
    const resentRes = await svc.fetch(
      `/v1/workspaces/${String(workspace.id)}/invitations/${firstId}/resend`,
      {
        method: "POST",
        headers: headers(owner.sessionToken),
      },
    );
    assert.equal(resentRes.status, 200);
    const resent = await json(resentRes);
    assert.ok(Number(resent.expiresAt) > Date.now() + 6 * DAY_MS);

    const emailsAfterResend = await svc.sentEmails();
    const freshToken = tokenFromEmailLink(emailsAfterResend[2]?.links[0] ?? "");

    // Invitee accepts; repeating accept is idempotent; another account cannot reuse the token.
    const accept1 = await svc.fetch("/v1/workspaces/invitations/accept", {
      method: "POST",
      headers: headers(invitee.sessionToken),
      body: JSON.stringify({ token: freshToken }),
    });
    assert.equal(accept1.status, 200);
    assert.equal((await json(accept1)).alreadyMember, false);

    const accept2 = await svc.fetch("/v1/workspaces/invitations/accept", {
      method: "POST",
      headers: headers(invitee.sessionToken),
      body: JSON.stringify({ token: freshToken }),
    });
    assert.equal(accept2.status, 200);
    assert.equal((await json(accept2)).alreadyMember, true);

    // Preview for the accepted member shows alreadyMember; for another account shows revoked.
    const previewAcceptedMember = await json(
      await svc.fetch("/v1/workspaces/invitations/preview", {
        method: "POST",
        headers: headers(invitee.sessionToken),
        body: JSON.stringify({ token: freshToken }),
      }),
    );
    assert.equal(previewAcceptedMember.status, "alreadyMember");

    const acceptByOther = await svc.fetch("/v1/workspaces/invitations/accept", {
      method: "POST",
      headers: headers(other.sessionToken),
      body: JSON.stringify({ token: freshToken }),
    });
    assert.equal(acceptByOther.status, 410);
    assert.equal((await json(acceptByOther)).code, "INVITATION_ALREADY_ACCEPTED");

    // Revoking an invitation blocks both preview and accept.
    const invToRevoke = await json(
      await svc.fetch(`/v1/workspaces/${String(workspace.id)}/invitations`, {
        method: "POST",
        headers: headers(owner.sessionToken),
        body: JSON.stringify({ emails: ["revoke-me@example.com"], role: "member" }),
      }),
    );
    const revokeId =
      (invToRevoke.results as { invitation: { id: string } }[])[0]?.invitation.id ?? "";
    const emailsBeforeRevoke = await svc.sentEmails();
    const revokedToken = tokenFromEmailLink(emailsBeforeRevoke[3]?.links[0] ?? "");

    const revokeRes = await svc.fetch(
      `/v1/workspaces/${String(workspace.id)}/invitations/${revokeId}/revoke`,
      { method: "POST", headers: headers(owner.sessionToken) },
    );
    assert.equal(revokeRes.status, 200);

    const revokedPreview = await json(
      await svc.fetch("/v1/workspaces/invitations/preview", {
        method: "POST",
        headers: headers(),
        body: JSON.stringify({ token: revokedToken }),
      }),
    );
    assert.deepEqual(revokedPreview, { status: "revoked" });

    const revokedAccept = await svc.fetch("/v1/workspaces/invitations/accept", {
      method: "POST",
      headers: headers(other.sessionToken),
      body: JSON.stringify({ token: revokedToken }),
    });
    assert.equal(revokedAccept.status, 410);
    assert.equal((await json(revokedAccept)).code, "INVITATION_REVOKED");
  });

  test("decline marks the invitation declined without emailing or recording an event for the inviter", async () => {
    const { svc, d1, owner, invitee, workspace } = await setup();

    await svc.fetch(`/v1/workspaces/${String(workspace.id)}/invitations`, {
      method: "POST",
      headers: headers(owner.sessionToken),
      body: JSON.stringify({ emails: [invitee.email], role: "member" }),
    });
    const emailsBefore = await svc.sentEmails();
    const token = tokenFromEmailLink(emailsBefore[0]?.links[0] ?? "");
    const eventsBefore = await d1
      .prepare("SELECT count(*) as c FROM workspace_member_events WHERE workspace_id = ?")
      .bind(workspace.id)
      .first<{ c: number }>();

    const declineRes = await svc.fetch("/v1/workspaces/invitations/decline", {
      method: "POST",
      headers: headers(invitee.sessionToken),
      body: JSON.stringify({ token }),
    });
    assert.equal(declineRes.status, 200);
    assert.deepEqual(await json(declineRes), { declined: true });

    // No email sent and no member event added.
    assert.equal((await svc.sentEmails()).length, emailsBefore.length);
    const eventsAfter = await d1
      .prepare("SELECT count(*) as c FROM workspace_member_events WHERE workspace_id = ?")
      .bind(workspace.id)
      .first<{ c: number }>();
    assert.equal(eventsAfter?.c, eventsBefore?.c);

    // Repeating decline is idempotent, and accepting afterwards fails.
    const declineAgain = await svc.fetch("/v1/workspaces/invitations/decline", {
      method: "POST",
      headers: headers(invitee.sessionToken),
      body: JSON.stringify({ token }),
    });
    assert.equal(declineAgain.status, 200);

    const acceptDeclined = await svc.fetch("/v1/workspaces/invitations/accept", {
      method: "POST",
      headers: headers(invitee.sessionToken),
      body: JSON.stringify({ token }),
    });
    assert.equal(acceptDeclined.status, 410);
    assert.equal((await json(acceptDeclined)).code, "INVITATION_REVOKED");
  });

  test("enforces permission matrix across Owner, Member (switch on and off), Guest, and non-member", async () => {
    const { svc, d1, owner, member, guest, other, workspace } = await setup();
    await addWorkspaceMember(d1, workspace.id, member, { invitedBy: owner, role: "member" });
    await addWorkspaceMember(d1, workspace.id, guest, { invitedBy: owner, role: "guest" });

    // Owner creates an invitation.
    const ownerCreate = await json(
      await svc.fetch(`/v1/workspaces/${String(workspace.id)}/invitations`, {
        method: "POST",
        headers: headers(owner.sessionToken),
        body: JSON.stringify({ emails: ["owner-invite@example.com"], role: "member" }),
      }),
    );
    const ownerInvId =
      (ownerCreate.results as { invitation: { id: string } }[])[0]?.invitation.id ?? "";

    // Member (members_can_invite = true) can invite and manage only their own invitations.
    const memberCreate = await svc.fetch(`/v1/workspaces/${String(workspace.id)}/invitations`, {
      method: "POST",
      headers: headers(member.sessionToken),
      body: JSON.stringify({ emails: ["member-invite@example.com"], role: "guest" }),
    });
    assert.equal(memberCreate.status, 200);
    const memberInvId =
      ((await json(memberCreate)).results as { invitation: { id: string } }[])[0]?.invitation.id ??
      "";

    // Member lists only their own invitations; Owner sees all.
    const memberList = await array(
      await svc.fetch(`/v1/workspaces/${String(workspace.id)}/invitations`, {
        headers: headers(member.sessionToken),
      }),
    );
    assert.deepEqual(
      memberList.map((item) => item.email),
      ["member-invite@example.com"],
    );
    const ownerList = await array(
      await svc.fetch(`/v1/workspaces/${String(workspace.id)}/invitations`, {
        headers: headers(owner.sessionToken),
      }),
    );
    assert.equal(ownerList.length, 2);

    // Member cannot revoke or resend Owner's invitation.
    for (const action of ["revoke", "resend"]) {
      const denied = await svc.fetch(
        `/v1/workspaces/${String(workspace.id)}/invitations/${ownerInvId}/${action}`,
        { method: "POST", headers: headers(member.sessionToken) },
      );
      assert.equal(denied.status, 403);
      assert.equal((await json(denied)).code, "OWNER_ONLY");
    }

    // Member can revoke their own invitation.
    const memberRevokeOwn = await svc.fetch(
      `/v1/workspaces/${String(workspace.id)}/invitations/${memberInvId}/revoke`,
      { method: "POST", headers: headers(member.sessionToken) },
    );
    assert.equal(memberRevokeOwn.status, 200);

    // Turning off members_can_invite blocks Member from creating, listing, resending, or revoking.
    await d1
      .prepare("UPDATE workspaces SET members_can_invite = 0 WHERE id = ?")
      .bind(workspace.id)
      .run();
    for (const req of [
      svc.fetch(`/v1/workspaces/${String(workspace.id)}/invitations`, {
        method: "POST",
        headers: headers(member.sessionToken),
        body: JSON.stringify({ emails: ["blocked@example.com"], role: "member" }),
      }),
      svc.fetch(`/v1/workspaces/${String(workspace.id)}/invitations`, {
        headers: headers(member.sessionToken),
      }),
      svc.fetch(`/v1/workspaces/${String(workspace.id)}/invitations/${ownerInvId}/revoke`, {
        method: "POST",
        headers: headers(member.sessionToken),
      }),
    ]) {
      const res = await req;
      assert.equal(res.status, 403);
      assert.equal((await json(res)).code, "OWNER_ONLY");
    }

    // Guest is refused with GUEST_READ_ONLY.
    for (const req of [
      svc.fetch(`/v1/workspaces/${String(workspace.id)}/invitations`, {
        method: "POST",
        headers: headers(guest.sessionToken),
        body: JSON.stringify({ emails: ["guest-try@example.com"], role: "guest" }),
      }),
      svc.fetch(`/v1/workspaces/${String(workspace.id)}/invitations`, {
        headers: headers(guest.sessionToken),
      }),
      svc.fetch(`/v1/workspaces/${String(workspace.id)}/invitations/${ownerInvId}/revoke`, {
        method: "POST",
        headers: headers(guest.sessionToken),
      }),
    ]) {
      const res = await req;
      assert.equal(res.status, 403);
      assert.equal((await json(res)).code, "GUEST_READ_ONLY");
    }

    // Non-member receives NOT_FOUND everywhere.
    for (const req of [
      svc.fetch(`/v1/workspaces/${String(workspace.id)}/invitations`, {
        method: "POST",
        headers: headers(other.sessionToken),
        body: JSON.stringify({ emails: ["stranger@example.com"], role: "member" }),
      }),
      svc.fetch(`/v1/workspaces/${String(workspace.id)}/invitations`, {
        headers: headers(other.sessionToken),
      }),
      svc.fetch(`/v1/workspaces/${String(workspace.id)}/invitations/${ownerInvId}/revoke`, {
        method: "POST",
        headers: headers(other.sessionToken),
      }),
    ]) {
      const res = await req;
      assert.equal(res.status, 404);
      assert.equal((await json(res)).code, "NOT_FOUND");
    }
  });

  test("enforces the 50/day per-account invitation cap and the 200-member per-Workspace cap", async () => {
    const { svc, d1, owner, invitee, workspace } = await setup();

    // Seed 49 recent invited events for owner inside the 24h window.
    const now = Date.now();
    await d1.batch(
      Array.from({ length: 49 }, (_, index) =>
        d1
          .prepare(
            "INSERT INTO workspace_member_events (id, workspace_id, kind, actor_account_id, subject_email, role, via, created_at) VALUES (?, ?, 'invited', ?, ?, 'member', 'invitation', ?)",
          )
          .bind(
            randomUUID(),
            workspace.id,
            owner.accountId,
            `seed${index}@example.com`,
            now - 1_000,
          ),
      ),
    );

    // 50th sends; 51st is rateLimited.
    const batchRes = await svc.fetch(`/v1/workspaces/${String(workspace.id)}/invitations`, {
      method: "POST",
      headers: headers(owner.sessionToken),
      body: JSON.stringify({
        emails: ["fifty@example.com", "fiftyone@example.com"],
        role: "member",
      }),
    });
    assert.equal(batchRes.status, 200);
    const batch = (await json(batchRes)).results as Record<string, unknown>[];
    assert.equal(batch[0]?.status, "sent");
    assert.deepEqual(batch[1], { email: "fiftyone@example.com", status: "rateLimited" });

    // Resend is also blocked by the 50/day cap.
    const invId = (batch[0]?.invitation as Record<string, unknown>).id;
    const resendBlocked = await svc.fetch(
      `/v1/workspaces/${String(workspace.id)}/invitations/${String(invId)}/resend`,
      { method: "POST", headers: headers(owner.sessionToken) },
    );
    assert.equal(resendBlocked.status, 429);
    assert.equal((await json(resendBlocked)).code, "INVITATION_RATE_LIMITED");

    // Extract the valid token from the 50th invitation before filling the Workspace to 200 members.
    const emails = await svc.sentEmails();
    const token50 = tokenFromEmailLink(emails[0]?.links[0] ?? "");

    // Fill the Workspace to 200 total members (Owner + 199 synthetic members).
    const chunkSize = 50;
    for (let offset = 0; offset < 199; offset += chunkSize) {
      const slice = Array.from({ length: Math.min(chunkSize, 199 - offset) }, (_, i) => offset + i);
      await d1.batch(
        slice.map((i) =>
          d1
            .prepare(
              "INSERT INTO workspace_memberships (workspace_id, account_id, role, joined_at, via) VALUES (?, ?, 'member', ?, 'invitation')",
            )
            .bind(workspace.id, `synthetic-member-${i}`, now),
        ),
      );
    }

    // Accepting the pending invitation fails with WORKSPACE_MEMBER_LIMIT_REACHED and does NOT consume the invitation.
    const acceptFull = await svc.fetch("/v1/workspaces/invitations/accept", {
      method: "POST",
      headers: headers(invitee.sessionToken),
      body: JSON.stringify({ token: token50 }),
    });
    assert.equal(acceptFull.status, 409);
    assert.equal((await json(acceptFull)).code, "WORKSPACE_MEMBER_LIMIT_REACHED");

    const invStillPending = await d1
      .prepare("SELECT status FROM workspace_invitations WHERE id = ?")
      .bind(invId)
      .first<{ status: string }>();
    assert.equal(invStillPending?.status, "pending");

    // Creating new invitations when already at 200 members also fails with WORKSPACE_MEMBER_LIMIT_REACHED.
    const createFull = await svc.fetch(`/v1/workspaces/${String(workspace.id)}/invitations`, {
      method: "POST",
      headers: headers(owner.sessionToken),
      body: JSON.stringify({ emails: ["overflow@example.com"], role: "guest" }),
    });
    assert.equal(createFull.status, 409);
    assert.equal((await json(createFull)).code, "WORKSPACE_MEMBER_LIMIT_REACHED");
  });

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
