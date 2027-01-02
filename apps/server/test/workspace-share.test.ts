import assert from "node:assert/strict";

import { afterEach, describe, test } from "vitest";

import { createTestAccount, type TestAccount } from "./accounts.ts";
import { startService, type TestService } from "./service.ts";
import { addWorkspaceMember } from "./workspaces.ts";

// Workspace Share popover & `Members can invite` API (ADR-0052, decision 0105, SIGO-587) through the built API Worker on
// miniflare D1: toggling `membersCanInvite` via `PUT /v1/workspaces/{id}` and listing collaborators (`GET /v1/workspaces/collaborators`).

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

async function createWorkspace(svc: TestService, owner: TestAccount, name: string, key: string) {
  const response = await svc.fetch("/v1/workspaces", {
    method: "POST",
    headers: headers(owner.sessionToken),
    body: JSON.stringify({ name, key, address: key.toLowerCase(), color: "tile-1" }),
  });
  assert.equal(response.status, 201);
  return json(response);
}

describe("Workspace API: Members can invite setting", () => {
  let service: TestService | undefined;
  afterEach(async () => {
    await service?.dispose();
    service = undefined;
  });

  test("Owner toggles membersCanInvite via update; turning it off blocks Member invitations immediately", async () => {
    service = await startService({ email: "recording" });
    const d1 = await service.d1();
    const owner = await createTestAccount(d1, { name: "Leen", email: "leen@example.com" });
    const member = await createTestAccount(d1, { name: "Mei", email: "mei@example.com" });
    const guest = await createTestAccount(d1, { name: "Sam", email: "sam@studio.dev" });
    const workspace = await createWorkspace(service, owner, "Payments", "PAY");
    await addWorkspaceMember(d1, String(workspace.id), member, { role: "member" });
    await addWorkspaceMember(d1, String(workspace.id), guest, { role: "guest" });

    assert.equal(workspace.membersCanInvite, true);
    assert.equal(workspace.canInvite, true);

    // Member can invite while membersCanInvite is on.
    const allowedInvite = await service.fetch(
      `/v1/workspaces/${String(workspace.id)}/invitations`,
      {
        method: "POST",
        headers: headers(member.sessionToken),
        body: JSON.stringify({ emails: ["first@example.com"], role: "member" }),
      },
    );
    assert.equal(allowedInvite.status, 200);

    // Member and Guest cannot toggle membersCanInvite.
    const memberToggle = await service.fetch(`/v1/workspaces/${String(workspace.id)}`, {
      method: "PUT",
      headers: headers(member.sessionToken),
      body: JSON.stringify({ membersCanInvite: false, version: 1 }),
    });
    assert.equal(memberToggle.status, 403);
    assert.equal((await json(memberToggle)).code, "OWNER_ONLY");

    const guestToggle = await service.fetch(`/v1/workspaces/${String(workspace.id)}`, {
      method: "PUT",
      headers: headers(guest.sessionToken),
      body: JSON.stringify({ membersCanInvite: false, version: 1 }),
    });
    assert.equal(guestToggle.status, 403);
    assert.equal((await json(guestToggle)).code, "GUEST_READ_ONLY");

    // Owner turns membersCanInvite off without changing name/key/color.
    const turnedOff = await service.fetch(`/v1/workspaces/${String(workspace.id)}`, {
      method: "PUT",
      headers: headers(owner.sessionToken),
      body: JSON.stringify({ membersCanInvite: false, version: 1 }),
    });
    assert.equal(turnedOff.status, 200);
    const updated = await json(turnedOff);
    assert.equal(updated.membersCanInvite, false);
    assert.equal(updated.canInvite, true);
    assert.equal(updated.version, 2);

    // Member immediately sees canInvite=false and is refused when calling invitations.create.
    const memberWorkspace = await json(
      await service.fetch(`/v1/workspaces/${String(workspace.id)}`, {
        headers: headers(member.sessionToken),
      }),
    );
    assert.equal(memberWorkspace.membersCanInvite, false);
    assert.equal(memberWorkspace.canInvite, false);

    const blockedInvite = await service.fetch(
      `/v1/workspaces/${String(workspace.id)}/invitations`,
      {
        method: "POST",
        headers: headers(member.sessionToken),
        body: JSON.stringify({ emails: ["second@example.com"], role: "member" }),
      },
    );
    assert.equal(blockedInvite.status, 403);
    assert.equal((await json(blockedInvite)).code, "OWNER_ONLY");

    // Owner can still invite while membersCanInvite is off.
    const ownerInvite = await service.fetch(`/v1/workspaces/${String(workspace.id)}/invitations`, {
      method: "POST",
      headers: headers(owner.sessionToken),
      body: JSON.stringify({ emails: ["owner-invite@example.com"], role: "member" }),
    });
    assert.equal(ownerInvite.status, 200);

    // Turning it back on restores Member invite permission.
    const turnedOn = await service.fetch(`/v1/workspaces/${String(workspace.id)}`, {
      method: "PUT",
      headers: headers(owner.sessionToken),
      body: JSON.stringify({ membersCanInvite: true, version: 2 }),
    });
    assert.equal(turnedOn.status, 200);
    assert.equal((await json(turnedOn)).membersCanInvite, true);

    const restoredInvite = await service.fetch(
      `/v1/workspaces/${String(workspace.id)}/invitations`,
      {
        method: "POST",
        headers: headers(member.sessionToken),
        body: JSON.stringify({ emails: ["second@example.com"], role: "guest" }),
      },
    );
    assert.equal(restoredInvite.status, 200);
  });
});

describe("Workspace API: collaborators suggestion endpoint", () => {
  let service: TestService | undefined;
  afterEach(async () => {
    await service?.dispose();
    service = undefined;
  });

  test("returns only collaborators from live Workspaces the caller owns and never leaks emails to Members or Guests", async () => {
    service = await startService();
    const d1 = await service.d1();
    const leen = await createTestAccount(d1, { name: "Leen", email: "leen@example.com" });
    const joy = await createTestAccount(d1, { name: "Joy Chen", email: "joy.chen@example.com" });
    const sam = await createTestAccount(d1, { name: "Sam Park", email: "sam@studio.dev" });
    const jordan = await createTestAccount(d1, {
      name: "Jordan Lee",
      email: "jordan@example.com",
    });
    const former = await createTestAccount(d1, {
      name: "Former Peer",
      email: "former@example.com",
    });
    const deletedPeer = await createTestAccount(d1, {
      name: "Deleted Workspace Peer",
      email: "deleted-peer@example.com",
    });
    const stranger = await createTestAccount(d1, {
      name: "Stranger",
      email: "stranger@example.com",
    });

    // Unauthenticated call is rejected.
    const anon = await service.fetch("/v1/workspaces/collaborators", {
      headers: headers(undefined),
    });
    assert.equal(anon.status, 401);

    // Leen owns Workspace A (with Joy and Former) and Workspace D (with Joy and Sam), and is a Member of Workspace B (owned by Jordan).
    const workspaceA = await createWorkspace(service, leen, "Payments", "PAY");
    await addWorkspaceMember(d1, String(workspaceA.id), joy, { role: "member" });
    await addWorkspaceMember(d1, String(workspaceA.id), former, { role: "member" });

    const workspaceD = await createWorkspace(service, leen, "Billing", "BIL");
    await addWorkspaceMember(d1, String(workspaceD.id), joy, { role: "guest" });
    await addWorkspaceMember(d1, String(workspaceD.id), sam, { role: "guest" });

    const workspaceB = await createWorkspace(service, jordan, "Platform", "PLT");
    await addWorkspaceMember(d1, String(workspaceB.id), leen, { role: "member" });
    await addWorkspaceMember(d1, String(workspaceB.id), joy, { role: "guest" });

    // Deleted Workspace C owned by Leen and shared with deletedPeer must not contribute collaborators.
    const workspaceC = await createWorkspace(service, leen, "Archived", "ARC");
    await addWorkspaceMember(d1, String(workspaceC.id), deletedPeer, { role: "member" });
    const deleted = await service.fetch(`/v1/workspaces/${String(workspaceC.id)}`, {
      method: "DELETE",
      headers: headers(leen.sessionToken),
      body: JSON.stringify({ version: 1 }),
    });
    assert.equal(deleted.status, 200);

    // Stranger owns an unrelated Workspace.
    await createWorkspace(service, stranger, "Secret", "SEC");

    // Remove Former from Workspace A so Former no longer shares a live owned Workspace with Leen.
    const removed = await service.fetch(
      `/v1/workspaces/${String(workspaceA.id)}/members/${former.accountId}`,
      { method: "DELETE", headers: headers(leen.sessionToken), body: JSON.stringify({}) },
    );
    assert.equal(removed.status, 200);

    // Leen sees deduplicated co-members ONLY from Workspaces Leen owns (Joy, Sam), never Jordan from Workspace B where Leen is only a Member.
    const collaborators = await array(
      await service.fetch("/v1/workspaces/collaborators", { headers: headers(leen.sessionToken) }),
    );
    assert.deepEqual(collaborators, [
      { accountId: joy.accountId, name: "Joy Chen", email: "joy.chen@example.com" },
      { accountId: sam.accountId, name: "Sam Park", email: "sam@studio.dev" },
    ]);
    // Verify no extra metadata (like Workspace ids/names/roles) is exposed.
    for (const item of collaborators) {
      assert.deepEqual(Object.keys(item).toSorted(), ["accountId", "email", "name"]);
    }

    // Jordan owns Workspace B and sees Leen and Joy (from Workspace B), never Sam from Workspace D.
    const jordanCollaborators = await array(
      await service.fetch("/v1/workspaces/collaborators", {
        headers: headers(jordan.sessionToken),
      }),
    );
    assert.deepEqual(jordanCollaborators, [
      { accountId: joy.accountId, name: "Joy Chen", email: "joy.chen@example.com" },
      { accountId: leen.accountId, name: "Leen", email: "leen@example.com" },
    ]);

    // Member (with members_can_invite = 1) and Guest who own no Workspaces cannot scrape any co-member emails.
    const memberCollaborators = await array(
      await service.fetch("/v1/workspaces/collaborators", { headers: headers(joy.sessionToken) }),
    );
    assert.deepEqual(memberCollaborators, []);

    const guestCollaborators = await array(
      await service.fetch("/v1/workspaces/collaborators", { headers: headers(sam.sessionToken) }),
    );
    assert.deepEqual(guestCollaborators, []);

    // Stranger has no shared Workspaces and gets an empty list.
    const strangerList = await array(
      await service.fetch("/v1/workspaces/collaborators", {
        headers: headers(stranger.sessionToken),
      }),
    );
    assert.deepEqual(strangerList, []);
  });
});
