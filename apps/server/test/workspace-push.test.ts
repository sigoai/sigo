import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";

import {
  pushInstallationPath,
  pushCredentialIssuedSchema,
  pushCredentialPath,
  pushCredentialSendSchema,
} from "@sigo/notifications/contract";
import { afterEach, describe, expect, test } from "vitest";

import { createTestAccount, createTestSession, type TestAccount } from "./accounts.ts";
import { createEnvironment, link } from "./environments.ts";
import { certifyGrantChange } from "./grant-fixtures.ts";
import { startService, type TestService } from "./service.ts";
import {
  ALERT_DELAY,
  ALERT_RETRY,
  alertAfter,
  openNotification,
  visiblePush,
} from "./workspace-push-helpers.ts";
import { addWorkspaceMember } from "./workspaces.ts";

// Workspace push notifications (ADR-0052, SIGO-593) and invitation preview by ID through the built API Worker:
// verifies that creating/resending an invitation or initiating an ownership transfer pushes via the existing
// Expo Push gateway channel using registered device tokens, deduplicates tokens across environments, prunes
// DeviceNotRegistered tokens, never fails writes on provider outage, and authorizes invitation preview by ID.

const WEB = "https://web.test";
const key = randomBytes(32);

function open(message: RecordedPush | undefined) {
  assert.ok(message);
  assert.doesNotMatch(visiblePush(message), /Payments|Leen|Mei/);
  return openNotification(message, key);
}

async function registerPhone(
  svc: TestService,
  account: TestAccount,
  token: string,
  platform: "ios" | "android" = "ios",
) {
  const response = await svc.fetch(`/v1/push/account-devices/${randomUUID()}`, {
    method: "PUT",
    headers: headers(account.sessionToken),
    body: JSON.stringify({ token, platform, encryptionKey: key.toString("base64") }),
  });
  assert.equal(response.status, 200);
}

interface RecordedPush {
  readonly to: string;
  readonly title?: string;
  readonly body?: string;
  readonly data?: unknown;
  readonly collapseId?: string;
  readonly interruptionLevel?: string;
}

function fakeExpoPush() {
  const messages: RecordedPush[] = [];
  const state = { attempts: 0, unavailable: false, unregisteredTokens: new Set<string>() };
  return {
    messages,
    state,
    async outbound(request: Request): Promise<Response> {
      const url = new URL(request.url);
      if (url.origin !== "https://exp.host") return new Response(null, { status: 599 });
      state.attempts += 1;
      if (state.unavailable) {
        await request.body?.cancel();
        return new Response(null, { status: 503 });
      }
      const parsed = JSON.parse(await request.text()) as RecordedPush;
      messages.push(parsed);
      if (state.unregisteredTokens.has(parsed.to)) {
        return Response.json({
          data: { status: "error", details: { error: "DeviceNotRegistered" } },
        });
      }
      return Response.json({ data: { status: "ok", id: randomUUID() } });
    },
  };
}

function headers(token?: string): Record<string, string> {
  return {
    Origin: WEB,
    "Content-Type": "application/json",
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
}

async function registerPushToken(
  svc: TestService,
  account: TestAccount,
  device: string,
  token: string,
  platform: "ios" | "android" = "ios",
): Promise<string> {
  const env = createEnvironment();
  const linked = await link(svc, account, env);
  assert.equal(linked.status, 200);
  const d1 = await svc.d1();
  await d1
    .prepare(
      "INSERT INTO push_registrations (environment_id, device, token, platform, registered_at) VALUES (?, ?, ?, ?, ?)",
    )
    .bind(env.id, device, token, platform, Date.now())
    .run();
  return env.id;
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
  return (await response.json()) as { id: string; name: string };
}

describe("Workspace push delivery and invitation preview by ID", () => {
  let service: TestService | undefined;
  afterEach(async () => {
    await service?.dispose();
    service = undefined;
  });

  test("delivers deduplicated push on invitation create and resend, skips unverified/unknown emails", async () => {
    const expo = fakeExpoPush();
    service = await startService({ email: "recording", outbound: expo.outbound });
    const d1 = await service.d1();
    const owner = await createTestAccount(d1, { name: "Leen", email: "leen@example.com" });
    const invitee = await createTestAccount(d1, { name: "Mei", email: "mei@example.com" });
    const unverified = await createTestAccount(d1, {
      name: "Unverified",
      email: "unverified@example.com",
    });
    await d1
      .prepare("UPDATE accounts SET email_verified = 0 WHERE id = ?")
      .bind(unverified.accountId)
      .run();
    const workspace = await createWorkspace(service, owner);

    const token = "ExpoPushToken[mei-iphone-1]";
    // Same phone registered across two computers under Mei's account: should receive one push, not two.
    await registerPushToken(service, invitee, "dev-1", token, "ios");
    await registerPushToken(service, invitee, "dev-2", token, "ios");
    await registerPhone(service, invitee, token);
    await registerPhone(service, unverified, "ExpoPushToken[unverified-phone]");
    await registerPushToken(service, invitee, "dev-3", "ExpoPushToken[computer-only]", "ios");

    const res = await service.fetch(`/v1/workspaces/${workspace.id}/invitations`, {
      method: "POST",
      headers: headers(owner.sessionToken),
      body: JSON.stringify({
        emails: ["mei@example.com", "unverified@example.com", "stranger@example.com"],
        role: "member",
      }),
    });
    assert.equal(res.status, 200);
    const created = (await res.json()) as {
      results: { email: string; status: string; invitation?: { id: string } }[];
    };
    const invitationId = created.results.find((r) => r.email === "mei@example.com")?.invitation?.id;
    assert.ok(invitationId);

    await alertAfter(service, workspace.id, ALERT_DELAY);
    await expect.poll(() => expo.messages.length).toBe(1);
    const [msg] = expo.messages;
    assert.ok(msg);
    assert.equal(msg.to, token);
    const content = open(msg);
    assert.equal(content.title, "Payments");
    assert.equal(msg.title, "Sigo");
    assert.equal(content.message, "Leen invited you to join Payments as a Member");
    assert.equal(msg.interruptionLevel, "active");
    const payload = content.membership;
    assert.deepEqual(payload, {
      kind: "workspace_invitation",
      service: service.origin.origin,
      workspaceId: workspace.id,
      workspaceName: "Payments",
      invitationId,
    });

    // Resend also pushes to the verified invitee.
    const resendRes = await service.fetch(
      `/v1/workspaces/${workspace.id}/invitations/${invitationId}/resend`,
      { method: "POST", headers: headers(owner.sessionToken) },
    );
    assert.equal(resendRes.status, 200);
    await alertAfter(service, workspace.id, ALERT_DELAY);
    await expect.poll(() => expo.messages.length).toBe(2);
    const decline = await service.fetch("/v1/workspaces/invitations/decline", {
      method: "POST",
      headers: headers(await createTestSession(d1, invitee.accountId)),
      body: JSON.stringify({ invitationId }),
    });
    assert.equal(decline.status, 200);
    await expect.poll(() => expo.messages.length).toBe(3);
    const withdrawal = expo.messages[2];
    assert.equal(withdrawal?.collapseId, msg.collapseId);
    assert.equal(withdrawal?.interruptionLevel, "passive");
    assert.deepEqual(open(withdrawal).state, "handled");
  });

  test("delivers push on ownership transfer creation", async () => {
    const expo = fakeExpoPush();
    service = await startService({ email: "recording", outbound: expo.outbound });
    const d1 = await service.d1();
    const owner = await createTestAccount(d1, { name: "Leen", email: "leen@example.com" });
    const member = await createTestAccount(d1, { name: "Mei", email: "mei@example.com" });
    const workspace = await createWorkspace(service, owner);
    await addWorkspaceMember(d1, workspace.id, member, { role: "member", invitedBy: owner });

    const token = "ExpoPushToken[mei-transfer-phone]";
    await registerPhone(service, member, token, "android");

    const res = await service.fetch(`/v1/workspaces/${workspace.id}/transfer`, {
      method: "POST",
      headers: headers(owner.sessionToken),
      body: JSON.stringify({ toAccountId: member.accountId }),
    });
    assert.equal(res.status, 201);
    const transfer = (await res.json()) as { id: string };

    await alertAfter(service, workspace.id, ALERT_DELAY);
    await expect.poll(() => expo.messages.length).toBe(1);
    const [msg] = expo.messages;
    assert.ok(msg);
    assert.equal(msg.to, token);
    const content = open(msg);
    assert.equal(content.title, "Payments");
    assert.equal(msg.body, undefined);
    assert.equal(content.message, "Leen wants you to own Payments");
    const payload = content.membership;
    assert.deepEqual(payload, {
      kind: "workspace_transfer",
      service: service.origin.origin,
      workspaceId: workspace.id,
      workspaceName: "Payments",
      transferId: transfer.id,
    });
    const cancel = await service.fetch(`/v1/workspaces/${workspace.id}/transfer/cancel`, {
      method: "POST",
      headers: headers(owner.sessionToken),
    });
    assert.equal(cancel.status, 200);
    await expect.poll(() => expo.messages.length).toBe(2);
    const withdrawal = open(expo.messages[1]);
    assert.equal(withdrawal.state, "handled");
    assert.equal(withdrawal.collapse, content.collapse);
  });

  test("prunes DeviceNotRegistered tokens and succeeds when Expo Push is unavailable", async () => {
    const expo = fakeExpoPush();
    service = await startService({ email: "recording", outbound: expo.outbound });
    const d1 = await service.d1();
    const owner = await createTestAccount(d1, { name: "Leen", email: "leen@example.com" });
    const invitee = await createTestAccount(d1, { name: "Mei", email: "mei@example.com" });
    const workspace = await createWorkspace(service, owner);

    const staleToken = "ExpoPushToken[stale-phone]";
    expo.state.unregisteredTokens.add(staleToken);
    await registerPhone(service, invitee, staleToken);

    const res = await service.fetch(`/v1/workspaces/${workspace.id}/invitations`, {
      method: "POST",
      headers: headers(owner.sessionToken),
      body: JSON.stringify({ emails: ["mei@example.com"], role: "guest" }),
    });
    assert.equal(res.status, 200);
    await alertAfter(service, workspace.id, ALERT_DELAY);
    await expect.poll(() => expo.messages.length).toBe(1);
    const remaining = await d1
      .prepare("SELECT COUNT(*) AS count FROM account_push_tokens WHERE token = ?")
      .bind(staleToken)
      .first<{ count: number }>();
    assert.equal(remaining?.count, 0);

    // Provider outage must not fail invitation creation.
    const invitee2 = await createTestAccount(d1, { name: "Ken", email: "ken@example.com" });
    await registerPhone(service, invitee2, "ExpoPushToken[ken-phone]");
    expo.state.unavailable = true;
    const outageRes = await service.fetch(`/v1/workspaces/${workspace.id}/invitations`, {
      method: "POST",
      headers: headers(owner.sessionToken),
      body: JSON.stringify({ emails: ["ken@example.com"], role: "member" }),
    });
    assert.equal(outageRes.status, 200);
    await alertAfter(service, workspace.id, ALERT_DELAY);
    await expect.poll(() => expo.state.attempts).toBe(2);
    expo.state.unavailable = false;
    await alertAfter(service, workspace.id, ALERT_RETRY);
    await expect.poll(() => expo.messages.length).toBe(2);
    assert.equal(open(expo.messages[1]).membership?.kind, "workspace_invitation");
  });

  test("rechecks failed invitations before retrying and skips resolved ones", async () => {
    const expo = fakeExpoPush();
    expo.state.unavailable = true;
    service = await startService({ email: "recording", outbound: expo.outbound });
    const d1 = await service.d1();
    const owner = await createTestAccount(d1, { name: "Leen", email: "leen@example.com" });
    const workspace = await createWorkspace(service, owner);
    const svc = service;
    const people = await Promise.all(
      ["accept", "decline", "revoke", "pending"].map(async (action) => {
        const account = await createTestAccount(d1, {
          name: action,
          email: action + "@example.com",
        });
        await registerPhone(svc, account, `ExpoPushToken[${action}]`);
        return account;
      }),
    );
    const inviteRes = await service.fetch(`/v1/workspaces/${workspace.id}/invitations`, {
      method: "POST",
      headers: headers(owner.sessionToken),
      body: JSON.stringify({ emails: people.map((person) => person.email), role: "guest" }),
    });
    assert.equal(inviteRes.status, 200);
    const { results } = (await inviteRes.json()) as { results: { invitation: { id: string } }[] };
    await alertAfter(service, workspace.id, ALERT_DELAY, 4);
    await expect.poll(() => expo.state.attempts).toBe(4);
    for (const [index, action] of ["accept", "decline", "revoke"].entries()) {
      const invitationId = results[index]?.invitation.id;
      const person = people[index];
      assert.ok(person && invitationId);
      const revoke = action === "revoke";
      const path = revoke
        ? `/v1/workspaces/${workspace.id}/invitations/${invitationId}/revoke`
        : `/v1/workspaces/invitations/${action}`;
      const result = await service.fetch(path, {
        method: "POST",
        headers: headers(revoke ? owner.sessionToken : person.sessionToken),
        ...(revoke ? {} : { body: JSON.stringify({ invitationId }) }),
      });
      assert.equal(result.status, 200);
    }
    expo.state.unavailable = false;
    // Only the invitation that nobody answered still waits.
    await alertAfter(service, workspace.id, ALERT_RETRY);
    await expect.poll(() => expo.messages.length).toBe(1);
    assert.equal(expo.messages[0]?.to, "ExpoPushToken[pending]");
    assert.equal(expo.state.attempts, 5);
  });

  test("sends a self-hosted invitation through the official gateway", async () => {
    const expo = fakeExpoPush();
    const gateway = await startService({ origin: "https://api.sigo.sh", outbound: expo.outbound });
    try {
      const device = randomUUID();
      const token = "ExpoPushToken[phone]";
      const issued = await gateway.fetch(pushInstallationPath(randomUUID(), "credentials"), {
        method: "POST",
        headers: headers(randomBytes(32).toString("base64url")),
        body: JSON.stringify({ registration: device, platform: "ios", token }),
      });
      const { credential } = pushCredentialIssuedSchema.parse(await issued.json());
      service = await startService({
        selfHosted: true,
        outbound: async (request) => {
          const url = new URL(request.url);
          assert.equal(url.origin, gateway.origin.origin);
          assert.equal(url.pathname, pushCredentialPath("send"));
          const body = await request.text();
          assert.equal(
            pushCredentialSendSchema.parse(JSON.parse(body)).message.data.registration,
            device,
          );
          return gateway.fetch(url.pathname, {
            method: "POST",
            headers: Object.fromEntries(request.headers),
            body,
          });
        },
      });
      const d1 = await service.d1();
      const owner = await createTestAccount(d1, { name: "Leen", email: "leen@example.com" });
      const invitee = await createTestAccount(d1, { name: "Mei", email: "mei@example.com" });
      const workspace = await createWorkspace(service, owner);
      const register = await service.fetch(`/v1/push/account-devices/${device}`, {
        method: "PUT",
        headers: headers(invitee.sessionToken),
        body: JSON.stringify({
          token,
          platform: "ios",
          encryptionKey: key.toString("base64"),
          gatewayCredential: { gateway: gateway.origin.origin, credential },
        }),
      });
      assert.equal(register.status, 200);
      const invite = await service.fetch(`/v1/workspaces/${workspace.id}/invitations`, {
        method: "POST",
        headers: headers(owner.sessionToken),
        body: JSON.stringify({ emails: [invitee.email], role: "guest" }),
      });
      assert.equal(invite.status, 200);
      await expect.poll(() => expo.messages.length).toBe(1);
      const content = open(expo.messages[0]);
      assert.equal(content.membership?.service, service.origin.origin);
      assert.equal(content.message, "Leen invited you to join Payments as a Guest");
    } finally {
      await gateway.dispose();
    }
  }, 90_000);

  test("previews an invitation by invitationId for verified matching recipient and hides from others", async () => {
    service = await startService({ workspaceEntitlement: "plan" });
    const d1 = await service.d1();
    const owner = await createTestAccount(d1, { name: "Leen", email: "leen@example.com" });
    const invitee = await createTestAccount(d1, { name: "Mei", email: "mei@example.com" });
    const bystander = await createTestAccount(d1, { name: "Sam", email: "sam@example.com" });
    await service.setAccountPlan("pro", owner.accountId);
    const designCrit = await createWorkspace(service, owner, "Design Crit", "DES");
    const payments = await createWorkspace(service, owner, "Payments", "PAY");
    await addWorkspaceMember(d1, designCrit.id, invitee, { role: "member", invitedBy: owner });
    await service.setAccountPlan("free", invitee.accountId);

    const createdRes = await service.fetch(`/v1/workspaces/${payments.id}/invitations`, {
      method: "POST",
      headers: headers(owner.sessionToken),
      body: JSON.stringify({ emails: ["mei@example.com"], role: "member" }),
    });
    assert.equal(createdRes.status, 200);
    const created = (await createdRes.json()) as {
      results: { invitation?: { id: string } }[];
    };
    const invitationId = created.results[0]?.invitation?.id;
    assert.ok(invitationId);

    // Unauthenticated preview by ID fails with 401.
    const unauthed = await service.fetch("/v1/workspaces/invitations/preview", {
      method: "POST",
      headers: headers(),
      body: JSON.stringify({ invitationId }),
    });
    assert.equal(unauthed.status, 401);

    // Bystander cannot preview someone else's invitation by ID (404, no info leak).
    const foreign = await service.fetch("/v1/workspaces/invitations/preview", {
      method: "POST",
      headers: headers(bystander.sessionToken),
      body: JSON.stringify({ invitationId }),
    });
    assert.equal(foreign.status, 404);

    // Matching verified invitee receives full pending preview including quota info and member avatars.
    const previewRes = await service.fetch("/v1/workspaces/invitations/preview", {
      method: "POST",
      headers: headers(invitee.sessionToken),
      body: JSON.stringify({ invitationId }),
    });
    assert.equal(previewRes.status, 200);
    const preview = (await previewRes.json()) as {
      status: string;
      workspace: { name: string; memberCount: number };
      inviterName: string;
      members: { name: string }[];
      viewer: {
        email: string;
        emailMatches: boolean;
        canJoin: boolean;
        joinedWorkspaceName?: string;
      };
    };
    assert.equal(preview.status, "pending");
    assert.equal(preview.workspace.name, "Payments");
    assert.equal(preview.inviterName, "Leen");
    assert.deepEqual(preview.members, [{ name: "Leen" }]);
    assert.equal(preview.viewer.emailMatches, true);
    assert.equal(preview.viewer.canJoin, false);
    assert.equal(preview.viewer.joinedWorkspaceName, "Design Crit");

    // Expired invitation preview by ID reports expired with inviterName.
    await certifyGrantChange(d1, payments.id, () =>
      d1
        .prepare("UPDATE workspace_invitations SET expires_at = ? WHERE id = ?")
        .bind(Date.now() - 1000, invitationId)
        .run(),
    );
    const expiredRes = await service.fetch("/v1/workspaces/invitations/preview", {
      method: "POST",
      headers: headers(invitee.sessionToken),
      body: JSON.stringify({ invitationId }),
    });
    assert.equal(expiredRes.status, 200);
    const expired = (await expiredRes.json()) as { status: string; inviterName: string };
    assert.equal(expired.status, "expired");
    assert.equal(expired.inviterName, "Leen");
  });

  test("delivers Workspace pushes to mobile-only accounts without linked computers via account_push_tokens", async () => {
    const expo = fakeExpoPush();
    service = await startService({ email: "recording", outbound: expo.outbound });
    const d1 = await service.d1();
    const owner = await createTestAccount(d1, { name: "Leen", email: "leen@example.com" });
    const mobileOnly = await createTestAccount(d1, { name: "Mei", email: "mei@example.com" });
    const switchedAccount = await createTestAccount(d1, { name: "Sam", email: "sam@example.com" });
    const workspace = await createWorkspace(service, owner);

    const deviceId = randomUUID();
    const token = "ExpoPushToken[mei-mobile-only-iphone]";

    // Unauthenticated registration is refused with 401.
    const unauthed = await service.fetch(`/v1/push/account-devices/${deviceId}`, {
      method: "PUT",
      headers: headers(),
      body: JSON.stringify({ token, platform: "ios" }),
    });
    assert.equal(unauthed.status, 401);

    const missingKey = await service.fetch(`/v1/push/account-devices/${deviceId}`, {
      method: "PUT",
      headers: headers(mobileOnly.sessionToken),
      body: JSON.stringify({ token, platform: "ios" }),
    });
    assert.equal(missingKey.status, 400);

    const encryptionKey = key.toString("base64");
    // Mobile-only account (zero rows in environment_links) registers its push token directly.
    const reg = await service.fetch(`/v1/push/account-devices/${deviceId}`, {
      method: "PUT",
      headers: headers(mobileOnly.sessionToken),
      body: JSON.stringify({ token, platform: "ios", encryptionKey }),
    });
    assert.equal(reg.status, 200);

    // Invitation push reaches mobileOnly despite having no linked computers.
    const inviteRes = await service.fetch(`/v1/workspaces/${workspace.id}/invitations`, {
      method: "POST",
      headers: headers(owner.sessionToken),
      body: JSON.stringify({ emails: [mobileOnly.email], role: "member" }),
    });
    assert.equal(inviteRes.status, 200);
    await alertAfter(service, workspace.id, ALERT_DELAY);
    await expect.poll(() => expo.messages.length).toBe(1);
    assert.equal(expo.messages[0]?.to, token);
    assert.equal(open(expo.messages[0]).membership?.kind, "workspace_invitation");

    const invitation = open(expo.messages[0]).membership;
    assert.ok(invitation?.kind === "workspace_invitation");
    const accept = await service.fetch("/v1/workspaces/invitations/accept", {
      method: "POST",
      headers: headers(mobileOnly.sessionToken),
      body: JSON.stringify({ invitationId: invitation.invitationId }),
    });
    assert.equal(accept.status, 200);
    await expect.poll(() => expo.messages.length).toBe(2);
    assert.equal(open(expo.messages[1]).state, "handled");

    // Ownership transfer reaches the phone once even if a computer registers the same token.
    await registerPushToken(service, mobileOnly, "dev-computer", token, "ios");
    const transferRes = await service.fetch(`/v1/workspaces/${workspace.id}/transfer`, {
      method: "POST",
      headers: headers(owner.sessionToken),
      body: JSON.stringify({ toAccountId: mobileOnly.accountId }),
    });
    assert.equal(transferRes.status, 201);
    await alertAfter(service, workspace.id, ALERT_DELAY);
    await expect.poll(() => expo.messages.length).toBe(3);
    assert.equal(open(expo.messages[2]).membership?.kind, "workspace_transfer");

    // Re-registering the same phone token under a different account transfers ownership of the token atomically.
    const deviceId2 = randomUUID();
    const regOther = await service.fetch(`/v1/push/account-devices/${deviceId2}`, {
      method: "PUT",
      headers: headers(switchedAccount.sessionToken),
      body: JSON.stringify({ token, platform: "ios", encryptionKey }),
    });
    assert.equal(regOther.status, 200);
    const oldRows = await d1
      .prepare("SELECT COUNT(*) AS count FROM account_push_tokens WHERE account_id = ?")
      .bind(mobileOnly.accountId)
      .first<{ count: number }>();
    assert.equal(oldRows?.count, 0);

    // DeviceNotRegistered prunes the token from account_push_tokens.
    expo.state.unregisteredTokens.add(token);
    const staleInvite = await service.fetch(`/v1/workspaces/${workspace.id}/invitations`, {
      method: "POST",
      headers: headers(owner.sessionToken),
      body: JSON.stringify({ emails: [switchedAccount.email], role: "guest" }),
    });
    assert.equal(staleInvite.status, 200);
    await alertAfter(service, workspace.id, ALERT_DELAY);
    await expect.poll(() => expo.messages.length).toBe(4);
    const remaining = await d1
      .prepare("SELECT COUNT(*) AS count FROM account_push_tokens WHERE token = ?")
      .bind(token)
      .first<{ count: number }>();
    assert.equal(remaining?.count, 0);

    // Re-register and delete explicitly via DELETE /v1/push/account-devices/{device}.
    const rereg = await service.fetch(`/v1/push/account-devices/${deviceId2}`, {
      method: "PUT",
      headers: headers(switchedAccount.sessionToken),
      body: JSON.stringify({ token: "ExpoPushToken[sam-fresh]", platform: "ios", encryptionKey }),
    });
    assert.equal(rereg.status, 200);
    const del = await service.fetch(`/v1/push/account-devices/${deviceId2}`, {
      method: "DELETE",
      headers: headers(switchedAccount.sessionToken),
    });
    assert.equal(del.status, 200);
    const afterDel = await d1
      .prepare("SELECT COUNT(*) AS count FROM account_push_tokens WHERE account_id = ?")
      .bind(switchedAccount.accountId)
      .first<{ count: number }>();
    assert.equal(afterDel?.count, 0);
  }, 90_000);
});
