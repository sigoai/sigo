import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { workspacePushPayloadSchema } from "@sigo/notifications/contract";
import { afterEach, describe, test } from "vitest";

import { createTestAccount, type TestAccount } from "./accounts.ts";
import { createEnvironment, link } from "./environments.ts";
import { certifyGrantChange } from "./grant-fixtures.ts";
import { startService, type TestService } from "./service.ts";
import { addWorkspaceMember } from "./workspaces.ts";

// Workspace push notifications (ADR-0052, SIGO-593) and invitation preview by ID through the built API Worker:
// verifies that creating/resending an invitation or initiating an ownership transfer pushes via the existing
// Expo Push gateway channel using registered device tokens, deduplicates tokens across environments, prunes
// DeviceNotRegistered tokens, never fails writes on provider outage, and authorizes invitation preview by ID.

const WEB = "https://web.test";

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
  const state = { unavailable: false, unregisteredTokens: new Set<string>() };
  return {
    messages,
    state,
    async outbound(request: Request): Promise<Response> {
      const url = new URL(request.url);
      if (url.origin !== "https://exp.host") return new Response(null, { status: 599 });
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
    body: JSON.stringify({ name, key, color: "tile-1" }),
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
    await registerPushToken(service, unverified, "dev-u", "ExpoPushToken[unverified-phone]", "ios");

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

    assert.equal(expo.messages.length, 1);
    const [msg] = expo.messages;
    assert.ok(msg);
    assert.equal(msg.to, token);
    assert.equal(msg.title, "Payments");
    assert.equal(msg.body, "Leen invited you to join Payments as a Member");
    assert.equal(msg.interruptionLevel, "active");
    const payload = workspacePushPayloadSchema.parse(msg.data);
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
    assert.equal(expo.messages.length, 2);
  });

  test("delivers push on ownership transfer creation", async () => {
    const expo = fakeExpoPush();
    service = await startService({ outbound: expo.outbound });
    const d1 = await service.d1();
    const owner = await createTestAccount(d1, { name: "Leen", email: "leen@example.com" });
    const member = await createTestAccount(d1, { name: "Mei", email: "mei@example.com" });
    const workspace = await createWorkspace(service, owner);
    await addWorkspaceMember(d1, workspace.id, member, { role: "member", invitedBy: owner });

    const token = "ExpoPushToken[mei-transfer-phone]";
    await registerPushToken(service, member, "dev-m", token, "ios");

    const res = await service.fetch(`/v1/workspaces/${workspace.id}/transfer`, {
      method: "POST",
      headers: headers(owner.sessionToken),
      body: JSON.stringify({ toAccountId: member.accountId }),
    });
    assert.equal(res.status, 201);
    const transfer = (await res.json()) as { id: string };

    assert.equal(expo.messages.length, 1);
    const [msg] = expo.messages;
    assert.ok(msg);
    assert.equal(msg.to, token);
    assert.equal(msg.title, "Payments");
    assert.equal(msg.body, "Leen wants you to own Payments");
    const payload = workspacePushPayloadSchema.parse(msg.data);
    assert.deepEqual(payload, {
      kind: "workspace_transfer",
      service: service.origin.origin,
      workspaceId: workspace.id,
      workspaceName: "Payments",
      transferId: transfer.id,
    });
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
    await registerPushToken(service, invitee, "dev-stale", staleToken, "ios");

    const res = await service.fetch(`/v1/workspaces/${workspace.id}/invitations`, {
      method: "POST",
      headers: headers(owner.sessionToken),
      body: JSON.stringify({ emails: ["mei@example.com"], role: "guest" }),
    });
    assert.equal(res.status, 200);
    const remaining = await d1
      .prepare("SELECT COUNT(*) AS count FROM push_registrations WHERE token = ?")
      .bind(staleToken)
      .first<{ count: number }>();
    assert.equal(remaining?.count, 0);

    // Provider outage must not fail invitation creation.
    const invitee2 = await createTestAccount(d1, { name: "Ken", email: "ken@example.com" });
    await registerPushToken(service, invitee2, "dev-ken", "ExpoPushToken[ken-phone]", "ios");
    expo.state.unavailable = true;
    const outageRes = await service.fetch(`/v1/workspaces/${workspace.id}/invitations`, {
      method: "POST",
      headers: headers(owner.sessionToken),
      body: JSON.stringify({ emails: ["ken@example.com"], role: "member" }),
    });
    assert.equal(outageRes.status, 200);
  });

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

    // Mobile-only account (zero rows in environment_links) registers its push token directly.
    const reg = await service.fetch(`/v1/push/account-devices/${deviceId}`, {
      method: "PUT",
      headers: headers(mobileOnly.sessionToken),
      body: JSON.stringify({ token, platform: "ios" }),
    });
    assert.equal(reg.status, 200);

    // Invitation push reaches mobileOnly despite having no linked computers.
    const inviteRes = await service.fetch(`/v1/workspaces/${workspace.id}/invitations`, {
      method: "POST",
      headers: headers(owner.sessionToken),
      body: JSON.stringify({ emails: [mobileOnly.email], role: "member" }),
    });
    assert.equal(inviteRes.status, 200);
    assert.equal(expo.messages.length, 1);
    assert.equal(expo.messages[0]?.to, token);
    assert.equal(
      workspacePushPayloadSchema.parse(expo.messages[0]?.data).kind,
      "workspace_invitation",
    );

    // Ownership transfer push also reaches mobileOnly without linked computers, and deduplicates if a computer later registers the same token.
    await addWorkspaceMember(d1, workspace.id, mobileOnly, { role: "member", invitedBy: owner });
    await registerPushToken(service, mobileOnly, "dev-computer", token, "ios");
    const transferRes = await service.fetch(`/v1/workspaces/${workspace.id}/transfer`, {
      method: "POST",
      headers: headers(owner.sessionToken),
      body: JSON.stringify({ toAccountId: mobileOnly.accountId }),
    });
    assert.equal(transferRes.status, 201);
    assert.equal(expo.messages.length, 2);
    assert.equal(
      workspacePushPayloadSchema.parse(expo.messages[1]?.data).kind,
      "workspace_transfer",
    );

    // Re-registering the same phone token under a different account transfers ownership of the token atomically.
    const deviceId2 = randomUUID();
    const regOther = await service.fetch(`/v1/push/account-devices/${deviceId2}`, {
      method: "PUT",
      headers: headers(switchedAccount.sessionToken),
      body: JSON.stringify({ token, platform: "ios" }),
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
    const remaining = await d1
      .prepare("SELECT COUNT(*) AS count FROM account_push_tokens WHERE token = ?")
      .bind(token)
      .first<{ count: number }>();
    assert.equal(remaining?.count, 0);

    // Re-register and delete explicitly via DELETE /v1/push/account-devices/{device}.
    const rereg = await service.fetch(`/v1/push/account-devices/${deviceId2}`, {
      method: "PUT",
      headers: headers(switchedAccount.sessionToken),
      body: JSON.stringify({ token: "ExpoPushToken[sam-fresh]", platform: "ios" }),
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
  });
});
