import assert from "node:assert/strict";

import { readAccountProfiles } from "@sigo/accounts/server";
import { handleSpacesRequest, type SpaceEntitlement } from "@sigo/spaces/server";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { afterEach, describe, test } from "vitest";

import { createTestAccount, createTestSession, type TestAccount } from "./accounts.ts";
import { startService, type TestService } from "./service.ts";
import { addSpaceMember } from "./spaces.ts";

// Space ownership transfer lifecycle (ADR-0046, ADR-0052, SIGO-591) through the built API Worker on miniflare D1
// and `handleSpacesRequest` for `SpaceEntitlement.canOwnSpace` quota tests.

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

async function createSpace(svc: TestService, owner: TestAccount, name = "Payments", key = "PAY") {
  const response = await svc.fetch("/v1/spaces", {
    method: "POST",
    headers: headers(owner.sessionToken),
    body: JSON.stringify({ name, key, color: "tile-1" }),
  });
  assert.equal(response.status, 201);
  return json(response);
}

describe("Space ownership transfer API", () => {
  let service: TestService | undefined;
  afterEach(async () => {
    await service?.dispose();
    service = undefined;
  });

  async function setup() {
    service = await startService();
    const d1 = await service.d1();
    const owner = await createTestAccount(d1, { name: "Leen", email: "leen@example.com" });
    const mei = await createTestAccount(d1, { name: "Mei", email: "mei@example.com" });
    const ken = await createTestAccount(d1, { name: "Ken", email: "ken@example.com" });
    const sam = await createTestAccount(d1, { name: "Sam", email: "sam@studio.dev" });
    const outsider = await createTestAccount(d1, { name: "Alex", email: "alex@example.com" });
    const space = await createSpace(service, owner);
    const spaceId = String(space.id);
    await addSpaceMember(d1, spaceId, mei, { role: "member", invitedBy: owner });
    await addSpaceMember(d1, spaceId, ken, { role: "member", invitedBy: owner });
    await addSpaceMember(d1, spaceId, sam, { role: "guest", invitedBy: owner });
    return { svc: service, d1, owner, mei, ken, sam, outsider, space, spaceId };
  }

  test("enforces Owner-only creation, Member-only recipients, and at most one pending transfer per Space", async () => {
    const { svc, owner, mei, ken, sam, outsider, spaceId } = await setup();

    // Non-member sees 404 on get and create.
    assert.equal(
      (
        await svc.fetch(`/v1/spaces/${spaceId}/transfer`, {
          headers: headers(outsider.sessionToken),
        })
      ).status,
      404,
    );
    assert.equal(
      (
        await svc.fetch(`/v1/spaces/${spaceId}/transfer`, {
          method: "POST",
          headers: headers(outsider.sessionToken),
          body: JSON.stringify({ toAccountId: mei.accountId }),
        })
      ).status,
      404,
    );

    // Member and Guest cannot initiate transfer.
    const memberCreate = await svc.fetch(`/v1/spaces/${spaceId}/transfer`, {
      method: "POST",
      headers: headers(mei.sessionToken),
      body: JSON.stringify({ toAccountId: ken.accountId }),
    });
    assert.equal(memberCreate.status, 403);
    assert.equal((await json(memberCreate)).code, "OWNER_ONLY");

    const guestCreate = await svc.fetch(`/v1/spaces/${spaceId}/transfer`, {
      method: "POST",
      headers: headers(sam.sessionToken),
      body: JSON.stringify({ toAccountId: mei.accountId }),
    });
    assert.equal(guestCreate.status, 403);
    assert.equal((await json(guestCreate)).code, "GUEST_READ_ONLY");

    // Owner cannot transfer to a Guest, to themselves, or to a non-member.
    for (const target of [sam.accountId, owner.accountId, outsider.accountId]) {
      const bad = await svc.fetch(`/v1/spaces/${spaceId}/transfer`, {
        method: "POST",
        headers: headers(owner.sessionToken),
        body: JSON.stringify({ toAccountId: target }),
      });
      assert.equal(bad.status, 400);
      assert.equal((await json(bad)).code, "INVALID_TRANSFER_TARGET");
    }

    // Initially no pending transfer.
    const initialGet = await svc.fetch(`/v1/spaces/${spaceId}/transfer`, {
      headers: headers(owner.sessionToken),
    });
    assert.equal(initialGet.status, 200);
    assert.equal(await initialGet.json(), null);

    // Owner creates transfer to Mei.
    const createdRes = await svc.fetch(`/v1/spaces/${spaceId}/transfer`, {
      method: "POST",
      headers: headers(owner.sessionToken),
      body: JSON.stringify({ toAccountId: mei.accountId }),
    });
    assert.equal(createdRes.status, 201);
    const transfer = await json(createdRes);
    assert.equal(transfer.spaceId, spaceId);
    assert.equal(transfer.fromAccountId, owner.accountId);
    assert.equal(transfer.fromName, "Leen");
    assert.equal(transfer.toAccountId, mei.accountId);
    assert.equal(transfer.toName, "Mei");

    // Second concurrent transfer on the same Space is rejected.
    const duplicate = await svc.fetch(`/v1/spaces/${spaceId}/transfer`, {
      method: "POST",
      headers: headers(owner.sessionToken),
      body: JSON.stringify({ toAccountId: ken.accountId }),
    });
    assert.equal(duplicate.status, 409);
    assert.equal((await json(duplicate)).code, "TRANSFER_ALREADY_PENDING");

    // Owner reads the pending transfer via GET.
    const currentRes = await svc.fetch(`/v1/spaces/${spaceId}/transfer`, {
      headers: headers(owner.sessionToken),
    });
    assert.equal(currentRes.status, 200);
    assert.deepEqual(await json(currentRes), transfer);
  });

  test("accepting swaps Owner and Member atomically, preserves Space version, updates Inbox and events, and notifies old Owner", async () => {
    const { svc, d1, owner, mei, ken, space, spaceId } = await setup();
    const meiDevice2 = await createTestSession(d1, mei.accountId);

    const created = await json(
      await svc.fetch(`/v1/spaces/${spaceId}/transfer`, {
        method: "POST",
        headers: headers(owner.sessionToken),
        body: JSON.stringify({ toAccountId: mei.accountId }),
      }),
    );

    // Mei sees the pending ownership transfer in Inbox Needs you on both devices; Ken does not.
    const meiInbox = await json(
      await svc.fetch("/v1/spaces/inbox", { headers: headers(mei.sessionToken) }),
    );
    const items = meiInbox.items as Record<string, unknown>[];
    assert.equal(items.length, 1);
    const inboxTransfer = items[0];
    assert.ok(inboxTransfer);
    assert.equal(inboxTransfer.kind, "ownership_transfer");
    assert.equal(inboxTransfer.id, created.id);
    assert.equal(inboxTransfer.fromName, "Leen");
    assert.equal(inboxTransfer.canOwn, true);
    assert.equal(inboxTransfer.ownedSpaceCount, 0);
    assert.deepEqual(inboxTransfer.space, {
      id: spaceId,
      name: "Payments",
      color: "tile-1",
    });

    const kenInbox = await json(
      await svc.fetch("/v1/spaces/inbox", { headers: headers(ken.sessionToken) }),
    );
    assert.deepEqual(kenInbox.items, []);

    // Ken cannot accept a transfer addressed to Mei.
    const wrongAccept = await svc.fetch(`/v1/spaces/${spaceId}/transfer/accept`, {
      method: "POST",
      headers: headers(ken.sessionToken),
      body: JSON.stringify({ transferId: created.id }),
    });
    assert.equal(wrongAccept.status, 404);

    // Mei accepts the transfer.
    const acceptRes = await svc.fetch(`/v1/spaces/${spaceId}/transfer/accept`, {
      method: "POST",
      headers: headers(mei.sessionToken),
      body: JSON.stringify({ transferId: created.id }),
    });
    assert.equal(acceptRes.status, 200);
    const acceptBody = await json(acceptRes);
    const acceptedSpace = acceptBody.space as Record<string, unknown>;
    assert.equal(acceptedSpace.id, spaceId);
    assert.equal(acceptedSpace.role, "owner");
    // Membership operations do not bump Space version (ADR-0052).
    assert.equal(acceptedSpace.version, space.version);

    // Re-accepting the same transfer is rejected as no longer pending.
    const repeatAccept = await svc.fetch(`/v1/spaces/${spaceId}/transfer/accept`, {
      method: "POST",
      headers: headers(mei.sessionToken),
      body: JSON.stringify({ transferId: created.id }),
    });
    assert.equal(repeatAccept.status, 409);
    assert.equal((await json(repeatAccept)).code, "TRANSFER_NOT_PENDING");

    // Roles swapped: Mei is now Owner, Leen is now Member, and spaces.owner_account_id matches Mei.
    const ownerRow = await d1
      .prepare("SELECT owner_account_id FROM spaces WHERE id = ?")
      .bind(spaceId)
      .first<{ owner_account_id: string }>();
    assert.equal(ownerRow?.owner_account_id, mei.accountId);

    const leenSpace = await json(
      await svc.fetch(`/v1/spaces/${spaceId}`, { headers: headers(owner.sessionToken) }),
    );
    assert.equal(leenSpace.role, "member");

    const members = (await (
      await svc.fetch(`/v1/spaces/${spaceId}/members`, { headers: headers(mei.sessionToken) })
    ).json()) as Record<string, unknown>[];
    assert.equal(members.find((m) => m.accountId === mei.accountId)?.role, "owner");
    assert.equal(members.find((m) => m.accountId === owner.accountId)?.role, "member");

    // Transferred event was recorded in membership history (visible to the new Owner).
    const events = (await (
      await svc.fetch(`/v1/spaces/${spaceId}/members/events`, {
        headers: headers(mei.sessionToken),
      })
    ).json()) as Record<string, unknown>[];
    assert.equal(events[0]?.kind, "transferred");
    assert.equal(events[0]?.actorAccountId, owner.accountId);
    assert.equal(events[0]?.subjectAccountId, mei.accountId);

    // Transfer item disappeared from Mei's second device Inbox immediately.
    const meiDevice2Inbox = await json(
      await svc.fetch("/v1/spaces/inbox", { headers: headers(meiDevice2) }),
    );
    assert.deepEqual(meiDevice2Inbox.items, []);

    // Old Owner received `transfer_accepted` informational notification in Inbox Done.
    const leenInbox = await json(
      await svc.fetch("/v1/spaces/inbox", { headers: headers(owner.sessionToken) }),
    );
    const notifs = leenInbox.notifications as Record<string, unknown>[];
    assert.equal(notifs.length, 1);
    assert.equal(notifs[0]?.kind, "transfer_accepted");
    assert.equal(notifs[0]?.actorName, "Mei");
    assert.deepEqual(notifs[0]?.space, { id: spaceId, name: "Payments", color: "tile-1" });
  });

  test("cancel and decline clear the pending transfer, update Inbox, notify Owner on decline, and allow a new transfer", async () => {
    const { svc, owner, mei, ken, spaceId } = await setup();

    // Create -> Cancel -> Mei's Inbox clears silently and Owner can create a new transfer.
    const first = await json(
      await svc.fetch(`/v1/spaces/${spaceId}/transfer`, {
        method: "POST",
        headers: headers(owner.sessionToken),
        body: JSON.stringify({ toAccountId: mei.accountId }),
      }),
    );

    const cancelRes = await svc.fetch(`/v1/spaces/${spaceId}/transfer/cancel`, {
      method: "POST",
      headers: headers(owner.sessionToken),
      body: JSON.stringify({}),
    });
    assert.equal(cancelRes.status, 200);
    assert.deepEqual(await json(cancelRes), { canceled: true });

    // Repeat cancel is idempotent.
    const repeatCancel = await svc.fetch(`/v1/spaces/${spaceId}/transfer/cancel`, {
      method: "POST",
      headers: headers(owner.sessionToken),
      body: JSON.stringify({}),
    });
    assert.equal(repeatCancel.status, 200);
    assert.deepEqual(await json(repeatCancel), { canceled: false });

    // Mei cannot accept the canceled transfer and sees no Inbox item or notification.
    const acceptCanceled = await svc.fetch(`/v1/spaces/${spaceId}/transfer/accept`, {
      method: "POST",
      headers: headers(mei.sessionToken),
      body: JSON.stringify({ transferId: first.id }),
    });
    assert.equal(acceptCanceled.status, 409);
    assert.equal((await json(acceptCanceled)).code, "TRANSFER_NOT_PENDING");

    assert.deepEqual(
      await json(await svc.fetch("/v1/spaces/inbox", { headers: headers(mei.sessionToken) })),
      { items: [], notifications: [] },
    );

    // Owner creates a second transfer to Ken -> Ken declines -> Leen gets `transfer_declined` notification.
    const second = await json(
      await svc.fetch(`/v1/spaces/${spaceId}/transfer`, {
        method: "POST",
        headers: headers(owner.sessionToken),
        body: JSON.stringify({ toAccountId: ken.accountId }),
      }),
    );

    const declineRes = await svc.fetch(`/v1/spaces/${spaceId}/transfer/decline`, {
      method: "POST",
      headers: headers(ken.sessionToken),
      body: JSON.stringify({ transferId: second.id }),
    });
    assert.equal(declineRes.status, 200);
    assert.deepEqual(await json(declineRes), { declined: true });

    // Pending transfer is now null and Leen received the decline notification.
    const afterDecline = await svc.fetch(`/v1/spaces/${spaceId}/transfer`, {
      headers: headers(owner.sessionToken),
    });
    assert.equal(await afterDecline.json(), null);

    const leenInbox = await json(
      await svc.fetch("/v1/spaces/inbox", { headers: headers(owner.sessionToken) }),
    );
    const notifs = leenInbox.notifications as Record<string, unknown>[];
    assert.equal(notifs.length, 1);
    assert.equal(notifs[0]?.kind, "transfer_declined");
    assert.equal(notifs[0]?.actorName, "Ken");
    assert.deepEqual(notifs[0]?.space, { id: spaceId, name: "Payments", color: "tile-1" });

    // Owner can start another transfer immediately after decline.
    const thirdRes = await svc.fetch(`/v1/spaces/${spaceId}/transfer`, {
      method: "POST",
      headers: headers(owner.sessionToken),
      body: JSON.stringify({ toAccountId: mei.accountId }),
    });
    assert.equal(thirdRes.status, 201);
  });

  test("rejects accept with SPACE_LIMIT_REACHED and exposes canOwn=false in Inbox when canOwnSpace denies", async () => {
    const { svc, d1, owner, mei, spaceId } = await setup();

    // Mei already owns 1 Space (at Free plan's 1-Space limit).
    await createSpace(svc, mei, "Personal", "PER");

    const created = await json(
      await svc.fetch(`/v1/spaces/${spaceId}/transfer`, {
        method: "POST",
        headers: headers(owner.sessionToken),
        body: JSON.stringify({ toAccountId: mei.accountId }),
      }),
    );

    // Toggleable entitlement: Free allows owning 1 Space; Pro allows unlimited.
    let plan: "free" | "pro" = "free";
    const entitlement: SpaceEntitlement = {
      allowsWrites: () => Promise.resolve(true),
      canOwnSpace: (_accountId, currentOwnedCount) =>
        Promise.resolve(plan === "pro" || currentOwnedCount < 1),
      canJoin: () => Promise.resolve(true),
    };
    const db = drizzle(d1);
    const callAsMei = async (path: string, init: RequestInit = {}) => {
      const response = await handleSpacesRequest(new Request(`https://service.test${path}`, init), {
        db,
        accountId: mei.accountId,
        entitlement,
        memberProfiles: (ids) => readAccountProfiles(db, ids),
        now: () => Date.now(),
        accountNotDeleting: () => sql<boolean>`1`,
      });
      assert.ok(response);
      return response;
    };

    // On Free: Inbox reports canOwn=false and ownedSpaceCount=1.
    const inboxFree = await json(await callAsMei("/v1/spaces/inbox"));
    const items = inboxFree.items as Record<string, unknown>[];
    assert.equal(items.length, 1);
    assert.equal(items[0]?.canOwn, false);
    assert.equal(items[0]?.ownedSpaceCount, 1);

    // Accepting on Free fails with 409 SPACE_LIMIT_REACHED and keeps transfer pending.
    const denied = await callAsMei(`/v1/spaces/${spaceId}/transfer/accept`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ transferId: created.id }),
    });
    assert.equal(denied.status, 409);
    assert.equal((await json(denied)).code, "SPACE_LIMIT_REACHED");

    // Still pending for Owner.
    const stillPending = await svc.fetch(`/v1/spaces/${spaceId}/transfer`, {
      headers: headers(owner.sessionToken),
    });
    assert.equal((await json(stillPending)).id, created.id);

    // Upgrading to Pro flips Inbox canOwn=true and lets acceptance succeed.
    plan = "pro";
    const inboxPro = await json(await callAsMei("/v1/spaces/inbox"));
    assert.equal((inboxPro.items as Record<string, unknown>[])[0]?.canOwn, true);

    const accepted = await callAsMei(`/v1/spaces/${spaceId}/transfer/accept`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ transferId: created.id }),
    });
    assert.equal(accepted.status, 200);
    assert.equal(((await json(accepted)).space as Record<string, unknown>).role, "owner");
  });

  test("rejects accept with SPACE_KEY_TAKEN if recipient already owns a Space with the same key", async () => {
    const { svc, owner, mei, spaceId } = await setup();
    await createSpace(svc, mei, "Mei Payments", "PAY");

    const created = await json(
      await svc.fetch(`/v1/spaces/${spaceId}/transfer`, {
        method: "POST",
        headers: headers(owner.sessionToken),
        body: JSON.stringify({ toAccountId: mei.accountId }),
      }),
    );

    const conflict = await svc.fetch(`/v1/spaces/${spaceId}/transfer/accept`, {
      method: "POST",
      headers: headers(mei.sessionToken),
      body: JSON.stringify({ transferId: created.id }),
    });
    assert.equal(conflict.status, 409);
    assert.equal((await json(conflict)).code, "SPACE_KEY_TAKEN");
  });

  test("cancels a pending transfer when the target Member is demoted to Guest or leaves the Space", async () => {
    const { svc, owner, mei, ken, spaceId } = await setup();

    // Transfer to Mei -> demote Mei to Guest -> pending transfer cancels.
    await svc.fetch(`/v1/spaces/${spaceId}/transfer`, {
      method: "POST",
      headers: headers(owner.sessionToken),
      body: JSON.stringify({ toAccountId: mei.accountId }),
    });
    const demoteRes = await svc.fetch(`/v1/spaces/${spaceId}/members/${mei.accountId}/role`, {
      method: "PUT",
      headers: headers(owner.sessionToken),
      body: JSON.stringify({ role: "guest" }),
    });
    assert.equal(demoteRes.status, 200);

    assert.equal(
      await (
        await svc.fetch(`/v1/spaces/${spaceId}/transfer`, {
          headers: headers(owner.sessionToken),
        })
      ).json(),
      null,
    );
    assert.deepEqual(
      await json(await svc.fetch("/v1/spaces/inbox", { headers: headers(mei.sessionToken) })),
      { items: [], notifications: [] },
    );

    // Transfer to Ken -> Ken leaves -> pending transfer cancels.
    const toKen = await svc.fetch(`/v1/spaces/${spaceId}/transfer`, {
      method: "POST",
      headers: headers(owner.sessionToken),
      body: JSON.stringify({ toAccountId: ken.accountId }),
    });
    assert.equal(toKen.status, 201);

    const leaveRes = await svc.fetch(`/v1/spaces/${spaceId}/leave`, {
      method: "POST",
      headers: headers(ken.sessionToken),
      body: JSON.stringify({}),
    });
    assert.equal(leaveRes.status, 200);

    assert.equal(
      await (
        await svc.fetch(`/v1/spaces/${spaceId}/transfer`, {
          headers: headers(owner.sessionToken),
        })
      ).json(),
      null,
    );
  });
});
