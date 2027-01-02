import assert from "node:assert/strict";
import { createHash } from "node:crypto";

import { afterEach, describe, test } from "vitest";

import { createTestAccount, type TestAccount } from "./accounts.ts";
import { certifyGrantChange } from "./grant-fixtures.ts";
import { startService, type TestService } from "./service.ts";
import { addWorkspaceMember } from "./workspaces.ts";

// Reusable Workspace Invite link API (ADR-0052, SIGO-588) through the built API Worker on miniflare D1:
// get, set (toggle, role, expiry), reset (token rotation), public preview, join via `admitMember` (`via=link`),
// idempotency, SHA-256 hash-only storage, and Owner-only authorization.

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

describe("Workspace Invite link API", () => {
  let service: TestService | undefined;
  afterEach(async () => {
    await service?.dispose();
    service = undefined;
  });

  async function setup() {
    service = await startService();
    const d1 = await service.d1();
    const owner = await createTestAccount(d1, { name: "Leen", email: "leen@example.com" });
    const member = await createTestAccount(d1, { name: "Mei", email: "mei@example.com" });
    const guest = await createTestAccount(d1, { name: "Sam", email: "sam@studio.dev" });
    const joinerA = await createTestAccount(d1, { name: "Ana", email: "ana@example.com" });
    const joinerB = await createTestAccount(d1, { name: "Ken", email: "ken@example.com" });
    const workspace = await createWorkspace(service, owner);
    return { svc: service, d1, owner, member, guest, joinerA, joinerB, workspace };
  }

  test("enables link with SHA-256 hash-only storage, previews publicly, joins with configured role, and is idempotent", async () => {
    const { svc, d1, owner, joinerA, joinerB, workspace } = await setup();
    const workspaceId = String(workspace.id);

    // Off by default.
    const initial = await svc.fetch(`/v1/workspaces/${workspaceId}/invite-link`, {
      headers: headers(owner.sessionToken),
    });
    assert.equal(initial.status, 200);
    assert.deepEqual(await json(initial), { enabled: false });

    // Owner enables link (defaults: member, never expires).
    const enabledRes = await svc.fetch(`/v1/workspaces/${workspaceId}/invite-link`, {
      method: "PUT",
      headers: headers(owner.sessionToken),
      body: JSON.stringify({ enabled: true }),
    });
    assert.equal(enabledRes.status, 200);
    const enabled = await json(enabledRes);
    assert.equal(enabled.enabled, true);
    assert.equal(enabled.role, "member");
    assert.equal(enabled.expires, "never");
    assert.equal(enabled.expiresAt, null);
    assert.equal(typeof enabled.token, "string");
    const token = String(enabled.token);
    assert.ok(token.startsWith("lnk_"), `Expected lnk_ token prefix, got ${token}`);
    assert.equal(typeof enabled.url, "string");
    assert.ok(String(enabled.url).includes(`/join/${token}`));

    // D1 stores only the SHA-256 digest of the token, never plaintext.
    const expectedHash = createHash("sha256").update(token).digest("hex");
    const dbRow = await d1
      .prepare(
        "SELECT token_hash, role, expires, expires_at FROM workspace_invite_links WHERE workspace_id = ?",
      )
      .bind(workspaceId)
      .first();
    assert.deepEqual(dbRow, {
      token_hash: expectedHash,
      role: "member",
      expires: "never",
      expires_at: null,
    });

    // Subsequent GET returns link metadata without raw token.
    const fetchedRes = await svc.fetch(`/v1/workspaces/${workspaceId}/invite-link`, {
      headers: headers(owner.sessionToken),
    });
    assert.equal(fetchedRes.status, 200);
    const fetched = await json(fetchedRes);
    assert.equal(fetched.enabled, true);
    assert.equal(fetched.role, "member");
    assert.equal(fetched.expires, "never");
    assert.equal(fetched.expiresAt, null);
    assert.equal(fetched.token, undefined);

    // Public preview (signed out) returns Workspace info, role, and member avatars.
    const signedOutPreviewRes = await svc.fetch("/v1/workspaces/invite-link/preview", {
      method: "POST",
      headers: headers(),
      body: JSON.stringify({ token }),
    });
    assert.equal(signedOutPreviewRes.status, 200);
    const signedOutPreview = await json(signedOutPreviewRes);
    assert.equal(signedOutPreview.status, "active");
    assert.equal(signedOutPreview.role, "member");
    assert.equal(signedOutPreview.viewer, undefined);
    assert.deepEqual(signedOutPreview.workspace, {
      id: workspaceId,
      name: "Payments",
      color: "tile-1",
      memberCount: 1,
    });

    // Signed-in preview includes viewer summary.
    const signedInPreviewRes = await svc.fetch("/v1/workspaces/invite-link/preview", {
      method: "POST",
      headers: headers(joinerA.sessionToken),
      body: JSON.stringify({ token }),
    });
    assert.equal(signedInPreviewRes.status, 200);
    const signedInPreview = await json(signedInPreviewRes);
    assert.equal(signedInPreview.status, "active");
    assert.deepEqual(signedInPreview.viewer, {
      email: "ana@example.com",
      name: "Ana",
      alreadyMember: false,
      canJoin: true,
    });

    // Joiner A joins via link -> admitted as member with via=link.
    const joinRes = await svc.fetch("/v1/workspaces/invite-link/join", {
      method: "POST",
      headers: headers(joinerA.sessionToken),
      body: JSON.stringify({ token }),
    });
    assert.equal(joinRes.status, 200);
    const joined = await json(joinRes);
    assert.equal(joined.alreadyMember, false);
    const joinedWorkspace = joined.workspace as Record<string, unknown>;
    assert.equal(joinedWorkspace.id, workspaceId);
    assert.equal(joinedWorkspace.role, "member");
    assert.equal(joinedWorkspace.memberCount, 2);

    // Repeating join is idempotent and does not duplicate membership events.
    const repeatRes = await svc.fetch("/v1/workspaces/invite-link/join", {
      method: "POST",
      headers: headers(joinerA.sessionToken),
      body: JSON.stringify({ token }),
    });
    assert.equal(repeatRes.status, 200);
    const repeated = await json(repeatRes);
    assert.equal(repeated.alreadyMember, true);

    // Preview after joining returns alreadyMember.
    const alreadyPreviewRes = await svc.fetch("/v1/workspaces/invite-link/preview", {
      method: "POST",
      headers: headers(joinerA.sessionToken),
      body: JSON.stringify({ token }),
    });
    assert.equal(alreadyPreviewRes.status, 200);
    assert.equal((await json(alreadyPreviewRes)).status, "alreadyMember");

    // Changing role to guest keeps the same token working and admits Joiner B as guest.
    const updateRoleRes = await svc.fetch(`/v1/workspaces/${workspaceId}/invite-link`, {
      method: "PUT",
      headers: headers(owner.sessionToken),
      body: JSON.stringify({ enabled: true, role: "guest" }),
    });
    assert.equal(updateRoleRes.status, 200);
    const updatedRole = await json(updateRoleRes);
    assert.equal(updatedRole.enabled, true);
    assert.equal(updatedRole.role, "guest");
    assert.equal(updatedRole.token, undefined);

    const guestJoinRes = await svc.fetch("/v1/workspaces/invite-link/join", {
      method: "POST",
      headers: headers(joinerB.sessionToken),
      body: JSON.stringify({ token }),
    });
    assert.equal(guestJoinRes.status, 200);
    const guestJoined = await json(guestJoinRes);
    assert.equal((guestJoined.workspace as Record<string, unknown>).role, "guest");

    // Verify member list `via` and membership events (no duplicate joined event for Joiner A).
    const members = await array(
      await svc.fetch(`/v1/workspaces/${workspaceId}/members`, {
        headers: headers(owner.sessionToken),
      }),
    );
    const anaRow = members.find((item) => item.accountId === joinerA.accountId);
    const kenRow = members.find((item) => item.accountId === joinerB.accountId);
    assert.equal(anaRow?.role, "member");
    assert.equal(anaRow?.via, "link");
    assert.equal(kenRow?.role, "guest");
    assert.equal(kenRow?.via, "link");

    const events = await array(
      await svc.fetch(`/v1/workspaces/${workspaceId}/members/events`, {
        headers: headers(owner.sessionToken),
      }),
    );
    const anaJoins = events.filter(
      (event) => event.kind === "joined" && event.subjectAccountId === joinerA.accountId,
    );
    assert.equal(anaJoins.length, 1);
    assert.equal(anaJoins[0]?.via, "link");
  });

  test("disabling, expiring, and resetting immediately invalidate the previous token", async () => {
    const { svc, d1, owner, joinerA, joinerB, workspace } = await setup();
    const workspaceId = String(workspace.id);

    // Enable with 7d expiry.
    const enabled = await json(
      await svc.fetch(`/v1/workspaces/${workspaceId}/invite-link`, {
        method: "PUT",
        headers: headers(owner.sessionToken),
        body: JSON.stringify({ enabled: true, role: "member", expires: "7d" }),
      }),
    );
    const firstToken = String(enabled.token);
    assert.equal(enabled.expires, "7d");
    assert.equal(typeof enabled.expiresAt, "number");

    // Reset rotates the token: old token immediately fails preview & join; new token succeeds.
    const resetRes = await svc.fetch(`/v1/workspaces/${workspaceId}/invite-link/reset`, {
      method: "POST",
      headers: headers(owner.sessionToken),
      body: JSON.stringify({}),
    });
    assert.equal(resetRes.status, 200);
    const reset = await json(resetRes);
    const secondToken = String(reset.token);
    assert.notEqual(secondToken, firstToken);
    assert.equal(reset.expires, "7d");

    const oldPreview = await json(
      await svc.fetch("/v1/workspaces/invite-link/preview", {
        method: "POST",
        headers: headers(),
        body: JSON.stringify({ token: firstToken }),
      }),
    );
    assert.deepEqual(oldPreview, { status: "linkOff" });

    const oldJoin = await svc.fetch("/v1/workspaces/invite-link/join", {
      method: "POST",
      headers: headers(joinerA.sessionToken),
      body: JSON.stringify({ token: firstToken }),
    });
    assert.equal(oldJoin.status, 410);
    assert.equal((await json(oldJoin)).code, "INVITE_LINK_INVALID");

    // New token works.
    const newJoin = await svc.fetch("/v1/workspaces/invite-link/join", {
      method: "POST",
      headers: headers(joinerA.sessionToken),
      body: JSON.stringify({ token: secondToken }),
    });
    assert.equal(newJoin.status, 200);

    // Backdate expiry into the past -> link is expired: preview returns linkOff, join returns 410, get returns enabled=false.
    await certifyGrantChange(d1, workspaceId, () =>
      d1
        .prepare("UPDATE workspace_invite_links SET expires_at = ? WHERE workspace_id = ?")
        .bind(Date.now() - DAY_MS, workspaceId)
        .run(),
    );

    const expiredPreview = await json(
      await svc.fetch("/v1/workspaces/invite-link/preview", {
        method: "POST",
        headers: headers(joinerB.sessionToken),
        body: JSON.stringify({ token: secondToken }),
      }),
    );
    assert.deepEqual(expiredPreview, {
      status: "linkOff",
      viewer: { email: "ken@example.com", name: "Ken" },
    });

    const expiredJoin = await svc.fetch("/v1/workspaces/invite-link/join", {
      method: "POST",
      headers: headers(joinerB.sessionToken),
      body: JSON.stringify({ token: secondToken }),
    });
    assert.equal(expiredJoin.status, 410);
    assert.equal((await json(expiredJoin)).code, "INVITE_LINK_INVALID");

    const expiredGet = await json(
      await svc.fetch(`/v1/workspaces/${workspaceId}/invite-link`, {
        headers: headers(owner.sessionToken),
      }),
    );
    assert.deepEqual(expiredGet, { enabled: false });

    // Re-enable with 1d expiry, then turn off -> token stops working immediately.
    const reenabled = await json(
      await svc.fetch(`/v1/workspaces/${workspaceId}/invite-link`, {
        method: "PUT",
        headers: headers(owner.sessionToken),
        body: JSON.stringify({ enabled: true, role: "guest", expires: "1d" }),
      }),
    );
    const thirdToken = String(reenabled.token);
    assert.notEqual(thirdToken, secondToken);

    const disableRes = await svc.fetch(`/v1/workspaces/${workspaceId}/invite-link`, {
      method: "PUT",
      headers: headers(owner.sessionToken),
      body: JSON.stringify({ enabled: false }),
    });
    assert.equal(disableRes.status, 200);
    assert.deepEqual(await json(disableRes), { enabled: false });

    const disabledPreview = await json(
      await svc.fetch("/v1/workspaces/invite-link/preview", {
        method: "POST",
        headers: headers(),
        body: JSON.stringify({ token: thirdToken }),
      }),
    );
    assert.deepEqual(disabledPreview, { status: "linkOff" });

    const disabledJoin = await svc.fetch("/v1/workspaces/invite-link/join", {
      method: "POST",
      headers: headers(joinerB.sessionToken),
      body: JSON.stringify({ token: thirdToken }),
    });
    assert.equal(disabledJoin.status, 410);
    assert.equal((await json(disabledJoin)).code, "INVITE_LINK_INVALID");

    // Disabled Invite link still lets a signed-in non-member request access without disclosing the Workspace name.
    const requestAccessRes = await svc.fetch("/v1/workspaces/access-requests", {
      method: "POST",
      headers: headers(joinerB.sessionToken),
      body: JSON.stringify({ target: { kind: "inviteLink", token: thirdToken } }),
    });
    assert.equal(requestAccessRes.status, 201);
    const createdRequest = await json(requestAccessRes);
    assert.equal(createdRequest.status, "pending");
  });

  test("only the Workspace Owner can read, change, or reset the Invite link", async () => {
    const { svc, d1, owner, member, guest, joinerA: outsider, workspace } = await setup();
    const workspaceId = String(workspace.id);
    await addWorkspaceMember(d1, workspaceId, member, { role: "member" });
    await addWorkspaceMember(d1, workspaceId, guest, { role: "guest" });

    await svc.fetch(`/v1/workspaces/${workspaceId}/invite-link`, {
      method: "PUT",
      headers: headers(owner.sessionToken),
      body: JSON.stringify({ enabled: true }),
    });

    // Outsider gets NOT_FOUND on every management endpoint.
    for (const req of [
      svc.fetch(`/v1/workspaces/${workspaceId}/invite-link`, {
        headers: headers(outsider.sessionToken),
      }),
      svc.fetch(`/v1/workspaces/${workspaceId}/invite-link`, {
        method: "PUT",
        headers: headers(outsider.sessionToken),
        body: JSON.stringify({ enabled: false }),
      }),
      svc.fetch(`/v1/workspaces/${workspaceId}/invite-link/reset`, {
        method: "POST",
        headers: headers(outsider.sessionToken),
        body: JSON.stringify({}),
      }),
    ]) {
      const res = await req;
      assert.equal(res.status, 404);
      assert.equal((await json(res)).code, "NOT_FOUND");
    }

    // Member gets OWNER_ONLY on get, set, and reset.
    for (const req of [
      svc.fetch(`/v1/workspaces/${workspaceId}/invite-link`, {
        headers: headers(member.sessionToken),
      }),
      svc.fetch(`/v1/workspaces/${workspaceId}/invite-link`, {
        method: "PUT",
        headers: headers(member.sessionToken),
        body: JSON.stringify({ enabled: false }),
      }),
      svc.fetch(`/v1/workspaces/${workspaceId}/invite-link/reset`, {
        method: "POST",
        headers: headers(member.sessionToken),
        body: JSON.stringify({}),
      }),
    ]) {
      const res = await req;
      assert.equal(res.status, 403);
      assert.equal((await json(res)).code, "OWNER_ONLY");
    }

    // Guest gets OWNER_ONLY on get and GUEST_READ_ONLY on set and reset.
    const guestGet = await svc.fetch(`/v1/workspaces/${workspaceId}/invite-link`, {
      headers: headers(guest.sessionToken),
    });
    assert.equal(guestGet.status, 403);
    assert.equal((await json(guestGet)).code, "OWNER_ONLY");

    for (const req of [
      svc.fetch(`/v1/workspaces/${workspaceId}/invite-link`, {
        method: "PUT",
        headers: headers(guest.sessionToken),
        body: JSON.stringify({ enabled: false }),
      }),
      svc.fetch(`/v1/workspaces/${workspaceId}/invite-link/reset`, {
        method: "POST",
        headers: headers(guest.sessionToken),
        body: JSON.stringify({}),
      }),
    ]) {
      const res = await req;
      assert.equal(res.status, 403);
      assert.equal((await json(res)).code, "GUEST_READ_ONLY");
    }
  });

  test("updating expiry keeps the token active, resetting when off fails, and deleting a Workspace invalidates its link", async () => {
    const { svc, owner, joinerA, workspace } = await setup();
    const workspaceId = String(workspace.id);

    // Resetting while off returns 410 INVITE_LINK_INVALID.
    const resetWhileOff = await svc.fetch(`/v1/workspaces/${workspaceId}/invite-link/reset`, {
      method: "POST",
      headers: headers(owner.sessionToken),
      body: JSON.stringify({}),
    });
    assert.equal(resetWhileOff.status, 410);
    assert.equal((await json(resetWhileOff)).code, "INVITE_LINK_INVALID");

    // Enable, then change expiry to 30d and back to never without rotating the token.
    const enabled = await json(
      await svc.fetch(`/v1/workspaces/${workspaceId}/invite-link`, {
        method: "PUT",
        headers: headers(owner.sessionToken),
        body: JSON.stringify({ enabled: true, expires: "1d" }),
      }),
    );
    const token = String(enabled.token);
    assert.equal(enabled.expires, "1d");

    const updated30d = await json(
      await svc.fetch(`/v1/workspaces/${workspaceId}/invite-link`, {
        method: "PUT",
        headers: headers(owner.sessionToken),
        body: JSON.stringify({ enabled: true, expires: "30d" }),
      }),
    );
    assert.equal(updated30d.expires, "30d");
    assert.equal(updated30d.token, undefined);
    assert.ok(Number(updated30d.expiresAt) > Number(enabled.expiresAt));

    const updatedNever = await json(
      await svc.fetch(`/v1/workspaces/${workspaceId}/invite-link`, {
        method: "PUT",
        headers: headers(owner.sessionToken),
        body: JSON.stringify({ enabled: true, expires: "never" }),
      }),
    );
    assert.equal(updatedNever.expires, "never");
    assert.equal(updatedNever.expiresAt, null);

    // Deleting the Workspace invalidates the link immediately on preview and join.
    const delRes = await svc.fetch(`/v1/workspaces/${workspaceId}`, {
      method: "DELETE",
      headers: headers(owner.sessionToken),
      body: JSON.stringify({ version: workspace.version }),
    });
    assert.equal(delRes.status, 200);

    const deletedPreview = await json(
      await svc.fetch("/v1/workspaces/invite-link/preview", {
        method: "POST",
        headers: headers(),
        body: JSON.stringify({ token }),
      }),
    );
    assert.deepEqual(deletedPreview, { status: "linkOff" });

    const deletedJoin = await svc.fetch("/v1/workspaces/invite-link/join", {
      method: "POST",
      headers: headers(joinerA.sessionToken),
      body: JSON.stringify({ token }),
    });
    assert.equal(deletedJoin.status, 410);
    assert.equal((await json(deletedJoin)).code, "INVITE_LINK_INVALID");
  });

  test("guards invite link writes against account deletion and soft-deleted Workspaces", async () => {
    const { svc, d1, owner, workspace } = await setup();
    const workspaceId = String(workspace.id);

    const enabledRes = await svc.fetch(`/v1/workspaces/${workspaceId}/invite-link`, {
      method: "PUT",
      headers: headers(owner.sessionToken),
      body: JSON.stringify({ enabled: true, role: "member", expires: "7d" }),
    });
    assert.equal(enabledRes.status, 200);
    const beforeRow = await d1
      .prepare(
        "SELECT token_hash, enabled, role FROM workspace_invite_links WHERE workspace_id = ?",
      )
      .bind(workspaceId)
      .first<{ token_hash: string; enabled: number; role: string }>();
    assert.ok(beforeRow);

    // Marking the Owner account as deleting blocks set (disable/update) and reset with 401 without mutating D1.
    await d1.prepare("UPDATE accounts SET deleting = 1 WHERE id = ?").bind(owner.accountId).run();

    const deletingDisable = await svc.fetch(`/v1/workspaces/${workspaceId}/invite-link`, {
      method: "PUT",
      headers: headers(owner.sessionToken),
      body: JSON.stringify({ enabled: false }),
    });
    assert.equal(deletingDisable.status, 401);

    const deletingUpdate = await svc.fetch(`/v1/workspaces/${workspaceId}/invite-link`, {
      method: "PUT",
      headers: headers(owner.sessionToken),
      body: JSON.stringify({ enabled: true, role: "guest" }),
    });
    assert.equal(deletingUpdate.status, 401);

    const deletingReset = await svc.fetch(`/v1/workspaces/${workspaceId}/invite-link/reset`, {
      method: "POST",
      headers: headers(owner.sessionToken),
      body: JSON.stringify({}),
    });
    assert.equal(deletingReset.status, 401);

    assert.deepEqual(
      await d1
        .prepare(
          "SELECT token_hash, enabled, role FROM workspace_invite_links WHERE workspace_id = ?",
        )
        .bind(workspaceId)
        .first(),
      beforeRow,
    );

    // Restoring deleting = 0 and soft-deleting the Workspace blocks both set and reset with 404.
    await d1.prepare("UPDATE accounts SET deleting = 0 WHERE id = ?").bind(owner.accountId).run();
    const delWorkspace = await svc.fetch(`/v1/workspaces/${workspaceId}`, {
      method: "DELETE",
      headers: headers(owner.sessionToken),
      body: JSON.stringify({ version: workspace.version }),
    });
    assert.equal(delWorkspace.status, 200);

    const deletedSet = await svc.fetch(`/v1/workspaces/${workspaceId}/invite-link`, {
      method: "PUT",
      headers: headers(owner.sessionToken),
      body: JSON.stringify({ enabled: false }),
    });
    assert.equal(deletedSet.status, 404);

    const deletedReset = await svc.fetch(`/v1/workspaces/${workspaceId}/invite-link/reset`, {
      method: "POST",
      headers: headers(owner.sessionToken),
      body: JSON.stringify({}),
    });
    assert.equal(deletedReset.status, 404);
  });
});
