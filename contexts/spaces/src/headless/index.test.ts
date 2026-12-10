import { clearAccessQueries } from "@sigo/state/react";
import { createTestQueryClient } from "@sigo/state/testing";
import { describe, expect, it } from "vitest";

import {
  clearSessionInviteLinkSecrets,
  createSpacesApi,
  SPACE_INBOX_POLL_INTERVAL_MS,
  spaceConflict,
  spaceErrorCode,
  spacesCleanup,
  spacesLoadProblem,
  spacesQueryKeys,
  syncInviteLinkSecret,
} from "./index.ts";

const ORIGIN = "https://service.test";
const SPACE = {
  id: "01930000-0000-7000-8000-000000000001",
  name: "Payments",
  key: "PAY",
  color: "tile-2",
  version: 1,
  role: "owner",
  memberCount: 1,
  membersCanInvite: true,
  canInvite: true,
  createdAt: 1,
  updatedAt: 1,
};

function recordingFetch(response: () => Response) {
  const requests: Request[] = [];
  const fetch = (request: Request) => {
    requests.push(request);
    return Promise.resolve(response());
  };
  return { requests, fetch };
}

describe("createSpacesApi", () => {
  it("creates a Space with POST /v1/spaces on the Service origin", async () => {
    const { requests, fetch } = recordingFetch(() => Response.json(SPACE, { status: 201 }));
    const api = createSpacesApi({ origin: ORIGIN, fetch });
    const space = await api.client.create({ name: "Payments", key: "PAY", color: "tile-2" });
    expect(space).toEqual(SPACE);
    const [request] = requests;
    expect(request?.method).toBe("POST");
    expect(request?.url).toBe(`${ORIGIN}/v1/spaces`);
    expect(await request?.json()).toEqual({ name: "Payments", key: "PAY", color: "tile-2" });
  });

  it("lists members with GET /v1/spaces/{id}/members and rejects a malformed member", async () => {
    const owner = {
      accountId: "leen",
      name: "Leen",
      email: "leen@example.com",
      role: "owner",
      via: "created",
      joinedAt: 1,
      you: true,
    };
    const guest = {
      accountId: "sam",
      name: "Sam",
      role: "guest",
      via: "link",
      joinedAt: 2,
      you: false,
    };
    const replies = [Response.json([owner, guest]), Response.json([{ ...guest, role: "admin" }])];
    const { requests, fetch } = recordingFetch(() => replies.shift() ?? Response.error());
    const api = createSpacesApi({ origin: ORIGIN, fetch });

    expect(await api.client.members.list({ id: SPACE.id })).toEqual([owner, guest]);
    expect(requests[0]?.method).toBe("GET");
    expect(requests[0]?.url).toBe(`${ORIGIN}/v1/spaces/${SPACE.id}/members`);
    await expect(api.client.members.list({ id: SPACE.id })).rejects.toBeInstanceOf(Error);
  });

  it("changes member roles, removes members, leaves Spaces, and loads events and impact", async () => {
    const updated = {
      accountId: "mei",
      name: "Mei",
      email: "mei@example.com",
      role: "guest",
      via: "invitation",
      joinedAt: 2,
      you: false,
    };
    const event = {
      id: "ev-1",
      kind: "removed",
      actorAccountId: "leen",
      actorName: "Leen",
      subjectAccountId: "ken",
      subjectName: "Ken",
      subjectEmail: null,
      role: "member",
      via: null,
      createdAt: 100,
    };
    const impact = {
      openTasks: 2,
      bots: 1,
      inProgressAttempts: 1,
      reviewRequests: 1,
      pendingInvitations: 0,
    };
    const replies = [
      Response.json(updated),
      Response.json({ removed: true }),
      Response.json({ left: true }),
      Response.json([event]),
      Response.json(impact),
    ];
    const { requests, fetch } = recordingFetch(() => replies.shift() ?? Response.error());
    const api = createSpacesApi({ origin: ORIGIN, fetch });

    expect(
      await api.client.members.setRole({ id: SPACE.id, accountId: "mei", role: "guest" }),
    ).toEqual(updated);
    expect(
      await api.client.members.remove({
        id: SPACE.id,
        accountId: "ken",
        reassignTasksTo: "leen",
      }),
    ).toEqual({ removed: true });
    expect(await api.client.leave({ id: SPACE.id })).toEqual({ left: true });
    expect(await api.client.members.events({ id: SPACE.id })).toEqual([event]);
    expect(await api.client.members.impact({ id: SPACE.id, accountId: "ken" })).toEqual(impact);

    const [setRoleReq, removeReq, leaveReq, eventsReq, impactReq] = requests;
    expect([setRoleReq?.method, setRoleReq?.url]).toEqual([
      "PUT",
      `${ORIGIN}/v1/spaces/${SPACE.id}/members/mei/role`,
    ]);
    expect(await setRoleReq?.json()).toEqual({ role: "guest" });
    expect([removeReq?.method, removeReq?.url]).toEqual([
      "DELETE",
      `${ORIGIN}/v1/spaces/${SPACE.id}/members/ken`,
    ]);
    expect(await removeReq?.json()).toEqual({ reassignTasksTo: "leen" });
    expect([leaveReq?.method, leaveReq?.url]).toEqual([
      "POST",
      `${ORIGIN}/v1/spaces/${SPACE.id}/leave`,
    ]);
    expect([eventsReq?.method, eventsReq?.url]).toEqual([
      "GET",
      `${ORIGIN}/v1/spaces/${SPACE.id}/members/events`,
    ]);
    expect([impactReq?.method, impactReq?.url]).toEqual([
      "GET",
      `${ORIGIN}/v1/spaces/${SPACE.id}/members/ken/impact`,
    ]);
    expect(spacesQueryKeys.memberEvents(ORIGIN, SPACE.id)).toEqual([
      "service",
      ORIGIN,
      "spaces",
      "memberEvents",
      SPACE.id,
    ]);
    expect(spacesQueryKeys.memberImpact(ORIGIN, SPACE.id, "ken")).toEqual([
      "service",
      ORIGIN,
      "spaces",
      "memberImpact",
      SPACE.id,
      "ken",
    ]);
  });

  it("surfaces typed error codes", async () => {
    const { fetch } = recordingFetch(() =>
      Response.json(
        { defined: true, code: "SPACE_KEY_TAKEN", status: 409, message: "taken" },
        { status: 409 },
      ),
    );
    const api = createSpacesApi({ origin: ORIGIN, fetch });
    const error: unknown = await api.client
      .create({ name: "Payments", key: "PAY", color: "tile-2" })
      .catch((caught: unknown) => caught);
    expect(spaceErrorCode(error)).toBe("SPACE_KEY_TAKEN");
    expect(spaceErrorCode(new Error("offline"))).toBeUndefined();
  });

  it("updates a Space with PUT /v1/spaces/{id} and exposes the latest Space on a version conflict", async () => {
    const latest = { ...SPACE, name: "Billing", version: 3 };
    const { requests, fetch } = recordingFetch(() =>
      Response.json(
        { defined: true, code: "VERSION_CONFLICT", status: 409, message: "changed", data: latest },
        { status: 409 },
      ),
    );
    const api = createSpacesApi({ origin: ORIGIN, fetch });
    const input = { id: SPACE.id, name: "Pay", key: "PAY", color: "tile-2", version: 1 } as const;
    const error: unknown = await api.client.update(input).catch((caught: unknown) => caught);
    const [request] = requests;
    expect(request?.method).toBe("PUT");
    expect(request?.url).toBe(`${ORIGIN}/v1/spaces/${SPACE.id}`);
    expect(await request?.json()).toEqual({ name: "Pay", key: "PAY", color: "tile-2", version: 1 });
    expect(spaceErrorCode(error)).toBe("VERSION_CONFLICT");
    expect(spaceConflict(error)).toEqual(latest);
    expect(spaceConflict(new Error("offline"))).toBeUndefined();
  });

  it("deletes with the version in a DELETE body, lists deleted Spaces, and restores with POST", async () => {
    const deleted = {
      id: SPACE.id,
      name: "Payments",
      key: "PAY",
      color: "tile-2",
      memberCount: 1,
      deletedAt: 10,
      restoreUntil: 10 + 7 * 24 * 60 * 60 * 1000,
    };
    const replies = [Response.json(deleted), Response.json([deleted]), Response.json(SPACE)];
    const { requests, fetch } = recordingFetch(() => replies.shift() ?? Response.error());
    const api = createSpacesApi({ origin: ORIGIN, fetch });

    expect(await api.client.delete({ id: SPACE.id, version: 4 })).toEqual(deleted);
    expect(await api.client.listDeleted()).toEqual([deleted]);
    expect(await api.client.restore({ id: SPACE.id })).toEqual(SPACE);

    const [remove, listed, restored] = requests;
    expect(remove?.method).toBe("DELETE");
    expect(remove?.url).toBe(`${ORIGIN}/v1/spaces/${SPACE.id}`);
    expect(await remove?.json()).toEqual({ version: 4 });
    expect([listed?.method, listed?.url]).toEqual(["GET", `${ORIGIN}/v1/spaces/deleted`]);
    expect([restored?.method, restored?.url]).toEqual([
      "POST",
      `${ORIGIN}/v1/spaces/${SPACE.id}/restore`,
    ]);
  });

  it("rejects responses that do not match the contract", async () => {
    const { fetch } = recordingFetch(() => Response.json([{ ...SPACE, color: "#fff" }]));
    const api = createSpacesApi({ origin: ORIGIN, fetch });
    await expect(api.client.list()).rejects.toThrow(
      "Server response output does not match expected schema",
    );
  });

  it("scopes query keys under the Service origin", () => {
    expect(spacesQueryKeys.list(ORIGIN)).toEqual(["service", ORIGIN, "spaces", "list"]);
    const api = createSpacesApi({
      origin: ORIGIN,
      fetch: () => Promise.reject(new Error("unused")),
    });
    expect(
      api.utils.list.queryOptions({ queryKey: spacesQueryKeys.list(ORIGIN) }).queryKey,
    ).toEqual(["service", ORIGIN, "spaces", "list"]);
    expect(spacesQueryKeys.inbox(ORIGIN)).toEqual(["service", ORIGIN, "spaces", "inbox"]);
    expect(SPACE_INBOX_POLL_INTERVAL_MS).toBe(60_000);
  });

  it("loads account-level Space Inbox items and marks notifications read", async () => {
    const inbox = {
      items: [
        {
          kind: "invitation" as const,
          id: "inv-1",
          space: { id: SPACE.id, name: "Payments", color: "tile-1" as const },
          inviterName: "Leen",
          role: "member" as const,
          canJoin: true,
          createdAt: 100,
          expiresAt: 200,
        },
      ],
      notifications: [
        {
          id: "notif-1",
          kind: "invitation_accepted" as const,
          space: { id: SPACE.id, name: "Payments", color: "tile-1" as const },
          actorName: "Mei",
          createdAt: 150,
        },
      ],
    };
    const replies = [Response.json(inbox), Response.json({ id: "notif-1", readAt: 300 })];
    const { requests, fetch } = recordingFetch(() => replies.shift() ?? Response.error());
    const api = createSpacesApi({ origin: ORIGIN, fetch });

    expect(await api.client.inbox.list()).toEqual(inbox);
    expect(await api.client.inbox.markNotificationRead({ notificationId: "notif-1" })).toEqual({
      id: "notif-1",
      readAt: 300,
    });

    const [listReq, readReq] = requests;
    expect([listReq?.method, listReq?.url]).toEqual(["GET", `${ORIGIN}/v1/spaces/inbox`]);
    expect([readReq?.method, readReq?.url]).toEqual([
      "POST",
      `${ORIGIN}/v1/spaces/inbox/notifications/notif-1/read`,
    ]);
  });

  it("reads, updates, resets, previews, and joins via the Invite link routes", async () => {
    const enabled = {
      enabled: true as const,
      role: "member" as const,
      expires: "7d" as const,
      expiresAt: 1000,
      createdAt: 100,
      updatedAt: 100,
      token: "lnk_secret-1",
      url: "https://web.test/join/lnk_secret-1",
    };
    const preview = {
      status: "active" as const,
      space: { id: SPACE.id, name: "Payments", color: "tile-2" as const, memberCount: 2 },
      role: "member" as const,
      members: [{ name: "Leen" }],
      expiresAt: 1000,
    };
    const replies = [
      Response.json({ enabled: false }),
      Response.json(enabled),
      Response.json({ ...enabled, token: "lnk_secret-2" }),
      Response.json(preview),
      Response.json({ space: SPACE, alreadyMember: false }),
    ];
    const { requests, fetch } = recordingFetch(() => replies.shift() ?? Response.error());
    const api = createSpacesApi({ origin: ORIGIN, fetch });

    expect(await api.client.inviteLink.get({ id: SPACE.id })).toEqual({ enabled: false });
    expect(
      await api.client.inviteLink.set({
        id: SPACE.id,
        enabled: true,
        role: "member",
        expires: "7d",
      }),
    ).toEqual(enabled);
    expect(await api.client.inviteLink.reset({ id: SPACE.id })).toEqual({
      ...enabled,
      token: "lnk_secret-2",
    });
    expect(await api.client.inviteLink.preview({ token: "lnk_secret-2" })).toEqual(preview);
    expect(await api.client.inviteLink.join({ token: "lnk_secret-2" })).toEqual({
      space: SPACE,
      alreadyMember: false,
    });

    const [getReq, setReq, resetReq, previewReq, joinReq] = requests;
    expect([getReq?.method, getReq?.url]).toEqual([
      "GET",
      `${ORIGIN}/v1/spaces/${SPACE.id}/invite-link`,
    ]);
    expect([setReq?.method, setReq?.url]).toEqual([
      "PUT",
      `${ORIGIN}/v1/spaces/${SPACE.id}/invite-link`,
    ]);
    expect([resetReq?.method, resetReq?.url]).toEqual([
      "POST",
      `${ORIGIN}/v1/spaces/${SPACE.id}/invite-link/reset`,
    ]);
    expect([previewReq?.method, previewReq?.url]).toEqual([
      "POST",
      `${ORIGIN}/v1/spaces/invite-link/preview`,
    ]);
    expect([joinReq?.method, joinReq?.url]).toEqual([
      "POST",
      `${ORIGIN}/v1/spaces/invite-link/join`,
    ]);
    expect(spacesQueryKeys.inviteLink(ORIGIN, SPACE.id)).toEqual([
      "service",
      ORIGIN,
      "spaces",
      "inviteLink",
      SPACE.id,
    ]);
    expect(spacesQueryKeys.inviteLinkPreview(ORIGIN, "lnk_secret-2")).toEqual([
      "service",
      ORIGIN,
      "spaces",
      "inviteLinkPreview",
      "lnk_secret-2",
    ]);
  });

  it("gets, creates, cancels, accepts, and declines Space ownership transfers", async () => {
    const transfer = {
      id: "tr-1",
      spaceId: SPACE.id,
      fromAccountId: "leen",
      fromName: "Leen",
      toAccountId: "mei",
      toName: "Mei",
      createdAt: 100,
    };
    const replies = [
      Response.json(null),
      Response.json(transfer, { status: 201 }),
      Response.json({ canceled: true }),
      Response.json({ space: SPACE }),
      Response.json({ declined: true }),
    ];
    const { requests, fetch } = recordingFetch(() => replies.shift() ?? Response.error());
    const api = createSpacesApi({ origin: ORIGIN, fetch });

    expect(await api.client.transfer.get({ id: SPACE.id })).toBeNull();
    expect(await api.client.transfer.create({ id: SPACE.id, toAccountId: "mei" })).toEqual(
      transfer,
    );
    expect(await api.client.transfer.cancel({ id: SPACE.id })).toEqual({ canceled: true });
    expect(await api.client.transfer.accept({ id: SPACE.id, transferId: "tr-1" })).toEqual({
      space: SPACE,
    });
    expect(await api.client.transfer.decline({ id: SPACE.id, transferId: "tr-1" })).toEqual({
      declined: true,
    });

    const [getReq, createReq, cancelReq, acceptReq, declineReq] = requests;
    expect([getReq?.method, getReq?.url]).toEqual([
      "GET",
      `${ORIGIN}/v1/spaces/${SPACE.id}/transfer`,
    ]);
    expect([createReq?.method, createReq?.url]).toEqual([
      "POST",
      `${ORIGIN}/v1/spaces/${SPACE.id}/transfer`,
    ]);
    expect(await createReq?.json()).toEqual({ toAccountId: "mei" });
    expect([cancelReq?.method, cancelReq?.url]).toEqual([
      "POST",
      `${ORIGIN}/v1/spaces/${SPACE.id}/transfer/cancel`,
    ]);
    expect([acceptReq?.method, acceptReq?.url]).toEqual([
      "POST",
      `${ORIGIN}/v1/spaces/${SPACE.id}/transfer/accept`,
    ]);
    expect(await acceptReq?.json()).toEqual({ transferId: "tr-1" });
    expect([declineReq?.method, declineReq?.url]).toEqual([
      "POST",
      `${ORIGIN}/v1/spaces/${SPACE.id}/transfer/decline`,
    ]);
    expect(spacesQueryKeys.transfer(ORIGIN, SPACE.id)).toEqual([
      "service",
      ORIGIN,
      "spaces",
      "transfer",
      SPACE.id,
    ]);
  });
});

describe("spacesLoadProblem", () => {
  async function listError(response: () => Response): Promise<unknown> {
    const api = createSpacesApi({ origin: ORIGIN, fetch: recordingFetch(response).fetch });
    return api.client.list().catch((caught: unknown) => caught);
  }

  it("reports a Service without the Space API as unavailable", async () => {
    expect(spacesLoadProblem(await listError(() => new Response(null, { status: 404 })))).toBe(
      "unavailable",
    );
    expect(
      spacesLoadProblem(
        await listError(() => Response.json({ error: "not_found" }, { status: 404 })),
      ),
    ).toBe("unavailable");
  });

  it("reports server failures as failed", async () => {
    expect(spacesLoadProblem(await listError(() => new Response("boom", { status: 500 })))).toBe(
      "failed",
    );
  });

  it("reports a request that never got a response as unreachable", async () => {
    const api = createSpacesApi({
      origin: ORIGIN,
      fetch: () => Promise.reject(new TypeError("Failed to fetch")),
    });
    const error: unknown = await api.client.list().catch((caught: unknown) => caught);
    expect(spacesLoadProblem(error)).toBe("unreachable");
  });
});

describe("session Invite link secret isolation and cleanup", () => {
  const OTHER_ORIGIN = "https://other.test";
  const ENABLED_META = {
    enabled: true as const,
    role: "member" as const,
    expires: "7d" as const,
    expiresAt: 1_000_000,
    createdAt: 100,
    updatedAt: 100,
  };
  const ENABLED_WITH_SECRET = {
    ...ENABLED_META,
    token: "lnk_secret-raw-token",
    url: "https://web.test/join/lnk_secret-raw-token?service=https%3A%2F%2Fservice.test",
  };

  it("isolates cached raw tokens per QueryClient and clears them on sign-out, scope cleanup, and query removal", () => {
    const clientA = createTestQueryClient();
    const clientB = createTestQueryClient();

    // Minting a link in clientA caches its raw token only for clientA.
    syncInviteLinkSecret(clientA, ORIGIN, SPACE.id, ENABLED_WITH_SECRET);
    syncInviteLinkSecret(clientA, OTHER_ORIGIN, SPACE.id, {
      ...ENABLED_META,
      token: "lnk_other-origin-token",
    });
    expect(syncInviteLinkSecret(clientA, ORIGIN, SPACE.id, ENABLED_META)).toEqual(
      ENABLED_WITH_SECRET,
    );
    expect(syncInviteLinkSecret(clientB, ORIGIN, SPACE.id, ENABLED_META)).toEqual(ENABLED_META);

    // Explicit sign-out cleanup clears only the signed-out origin.
    clearSessionInviteLinkSecrets(clientA, ORIGIN);
    expect(syncInviteLinkSecret(clientA, ORIGIN, SPACE.id, ENABLED_META)).toEqual(ENABLED_META);
    expect(syncInviteLinkSecret(clientA, OTHER_ORIGIN, SPACE.id, ENABLED_META)).toEqual({
      ...ENABLED_META,
      token: "lnk_other-origin-token",
    });

    // Access scope cleanup (`spacesCleanup`) clears raw tokens for the closed Service origin.
    syncInviteLinkSecret(clientA, ORIGIN, SPACE.id, ENABLED_WITH_SECRET);
    clearAccessQueries(clientA, { kind: "service", origin: ORIGIN }, [], [spacesCleanup]);
    expect(syncInviteLinkSecret(clientA, ORIGIN, SPACE.id, ENABLED_META)).toEqual(ENABLED_META);

    // Removing the inviteLink query from the QueryClient (as `clearServiceAccountQueries` does) also wipes the secret.
    syncInviteLinkSecret(clientA, ORIGIN, SPACE.id, ENABLED_WITH_SECRET);
    clientA.setQueryData(spacesQueryKeys.inviteLink(ORIGIN, SPACE.id), ENABLED_WITH_SECRET);
    clientA.removeQueries({ queryKey: spacesQueryKeys.inviteLink(ORIGIN, SPACE.id) });
    expect(syncInviteLinkSecret(clientA, ORIGIN, SPACE.id, ENABLED_META)).toEqual(ENABLED_META);
  });
});
