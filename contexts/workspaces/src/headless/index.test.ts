import { clearAccessQueries } from "@sigo/state/react";
import { createTestQueryClient } from "@sigo/state/testing";
import { describe, expect, it } from "vitest";

import {
  clearSessionInviteLinkSecrets,
  createWorkspacesApi,
  WORKSPACE_INBOX_POLL_INTERVAL_MS,
  workspaceConflict,
  workspaceErrorCode,
  workspacesCleanup,
  workspacesLoadProblem,
  workspacesQueryKeys,
  syncInviteLinkSecret,
} from "./index.ts";

const ORIGIN = "https://service.test";
const WORKSPACE = {
  id: "01930000-0000-7000-8000-000000000001",
  name: "Payments",
  key: "PAY",
  address: "pay",
  formerAddresses: [],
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

describe("createWorkspacesApi", () => {
  it("creates a Workspace with POST /v1/workspaces on the Service origin", async () => {
    const { requests, fetch } = recordingFetch(() => Response.json(WORKSPACE, { status: 201 }));
    const api = createWorkspacesApi({ origin: ORIGIN, fetch });
    const workspace = await api.client.create({
      name: "Payments",
      key: "PAY",
      address: "payments",
      color: "tile-2",
    });
    expect(workspace).toEqual(WORKSPACE);
    const [request] = requests;
    expect(request?.method).toBe("POST");
    expect(request?.url).toBe(`${ORIGIN}/v1/workspaces`);
    expect(await request?.json()).toEqual({
      name: "Payments",
      key: "PAY",
      address: "payments",
      color: "tile-2",
    });
  });

  it("polls and cancels the same Lark setup attempt", async () => {
    const attempt = crypto.randomUUID();
    const replies = [
      Response.json({ status: "waiting", company: null, error: null }),
      Response.json({ cancelled: true }),
    ];
    const { requests, fetch } = recordingFetch(() => replies.shift() ?? Response.error());
    const api = createWorkspacesApi({ origin: ORIGIN, fetch });
    const input = { id: WORKSPACE.id, attempt };
    const endpoint = `${ORIGIN}/v1/workspaces/${WORKSPACE.id}/lark`;

    expect(await api.client.lark.read(input)).toMatchObject({ status: "waiting" });
    expect(await api.client.lark.cancel(input)).toEqual({ cancelled: true });
    const [poll, cancel] = requests;
    expect([poll?.method, poll?.url]).toEqual(["GET", `${endpoint}?attempt=${attempt}`]);
    expect([cancel?.method, cancel?.url]).toEqual(["DELETE", endpoint]);
    expect(await cancel?.json()).toEqual({ attempt });
  });

  it("lists members with GET /v1/workspaces/{id}/members and rejects a malformed member", async () => {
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
    const api = createWorkspacesApi({ origin: ORIGIN, fetch });

    expect(await api.client.members.list({ id: WORKSPACE.id })).toEqual([owner, guest]);
    expect(requests[0]?.method).toBe("GET");
    expect(requests[0]?.url).toBe(`${ORIGIN}/v1/workspaces/${WORKSPACE.id}/members`);
    await expect(api.client.members.list({ id: WORKSPACE.id })).rejects.toBeInstanceOf(Error);
  });

  it("changes member roles, removes members, leaves Workspaces, and loads events and impact", async () => {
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
    const api = createWorkspacesApi({ origin: ORIGIN, fetch });

    expect(
      await api.client.members.setRole({ id: WORKSPACE.id, accountId: "mei", role: "guest" }),
    ).toEqual(updated);
    expect(
      await api.client.members.remove({
        id: WORKSPACE.id,
        accountId: "ken",
        reassignTasksTo: "leen",
      }),
    ).toEqual({ removed: true });
    expect(await api.client.leave({ id: WORKSPACE.id })).toEqual({ left: true });
    expect(await api.client.members.events({ id: WORKSPACE.id })).toEqual([event]);
    expect(await api.client.members.impact({ id: WORKSPACE.id, accountId: "ken" })).toEqual(impact);

    const [setRoleReq, removeReq, leaveReq, eventsReq, impactReq] = requests;
    expect([setRoleReq?.method, setRoleReq?.url]).toEqual([
      "PUT",
      `${ORIGIN}/v1/workspaces/${WORKSPACE.id}/members/mei/role`,
    ]);
    expect(await setRoleReq?.json()).toEqual({ role: "guest" });
    expect([removeReq?.method, removeReq?.url]).toEqual([
      "DELETE",
      `${ORIGIN}/v1/workspaces/${WORKSPACE.id}/members/ken`,
    ]);
    expect(await removeReq?.json()).toEqual({ reassignTasksTo: "leen" });
    expect([leaveReq?.method, leaveReq?.url]).toEqual([
      "POST",
      `${ORIGIN}/v1/workspaces/${WORKSPACE.id}/leave`,
    ]);
    expect([eventsReq?.method, eventsReq?.url]).toEqual([
      "GET",
      `${ORIGIN}/v1/workspaces/${WORKSPACE.id}/members/events`,
    ]);
    expect([impactReq?.method, impactReq?.url]).toEqual([
      "GET",
      `${ORIGIN}/v1/workspaces/${WORKSPACE.id}/members/ken/impact`,
    ]);
    expect(workspacesQueryKeys.memberEvents(ORIGIN, WORKSPACE.id)).toEqual([
      "service",
      ORIGIN,
      "workspaces",
      "memberEvents",
      WORKSPACE.id,
    ]);
    expect(workspacesQueryKeys.memberImpact(ORIGIN, WORKSPACE.id, "ken")).toEqual([
      "service",
      ORIGIN,
      "workspaces",
      "memberImpact",
      WORKSPACE.id,
      "ken",
    ]);
  });

  it("surfaces typed error codes", async () => {
    const { fetch } = recordingFetch(() =>
      Response.json(
        { defined: true, code: "WORKSPACE_KEY_TAKEN", status: 409, message: "taken" },
        { status: 409 },
      ),
    );
    const api = createWorkspacesApi({ origin: ORIGIN, fetch });
    const error: unknown = await api.client
      .create({ name: "Payments", key: "PAY", address: "payments", color: "tile-2" })
      .catch((caught: unknown) => caught);
    expect(workspaceErrorCode(error)).toBe("WORKSPACE_KEY_TAKEN");
    expect(workspaceErrorCode(new Error("offline"))).toBeUndefined();
  });

  it("updates a Workspace with PUT /v1/workspaces/{id} and exposes the latest Workspace on a version conflict", async () => {
    const latest = { ...WORKSPACE, name: "Billing", version: 3 };
    const { requests, fetch } = recordingFetch(() =>
      Response.json(
        { defined: true, code: "VERSION_CONFLICT", status: 409, message: "changed", data: latest },
        { status: 409 },
      ),
    );
    const api = createWorkspacesApi({ origin: ORIGIN, fetch });
    const input = {
      id: WORKSPACE.id,
      name: "Pay",
      key: "PAY",
      color: "tile-2",
      version: 1,
    } as const;
    const error: unknown = await api.client.update(input).catch((caught: unknown) => caught);
    const [request] = requests;
    expect(request?.method).toBe("PUT");
    expect(request?.url).toBe(`${ORIGIN}/v1/workspaces/${WORKSPACE.id}`);
    expect(await request?.json()).toEqual({ name: "Pay", key: "PAY", color: "tile-2", version: 1 });
    expect(workspaceErrorCode(error)).toBe("VERSION_CONFLICT");
    expect(workspaceConflict(error)).toEqual(latest);
    expect(workspaceConflict(new Error("offline"))).toBeUndefined();
  });

  it("deletes with the version in a DELETE body, lists deleted Workspaces, and restores with POST", async () => {
    const deleted = {
      id: WORKSPACE.id,
      name: "Payments",
      key: "PAY",
      color: "tile-2",
      memberCount: 1,
      deletedAt: 10,
      restoreUntil: 10 + 7 * 24 * 60 * 60 * 1000,
    };
    const replies = [Response.json(deleted), Response.json([deleted]), Response.json(WORKSPACE)];
    const { requests, fetch } = recordingFetch(() => replies.shift() ?? Response.error());
    const api = createWorkspacesApi({ origin: ORIGIN, fetch });

    expect(await api.client.delete({ id: WORKSPACE.id, version: 4 })).toEqual(deleted);
    expect(await api.client.listDeleted()).toEqual([deleted]);
    expect(await api.client.restore({ id: WORKSPACE.id })).toEqual(WORKSPACE);

    const [remove, listed, restored] = requests;
    expect(remove?.method).toBe("DELETE");
    expect(remove?.url).toBe(`${ORIGIN}/v1/workspaces/${WORKSPACE.id}`);
    expect(await remove?.json()).toEqual({ version: 4 });
    expect([listed?.method, listed?.url]).toEqual(["GET", `${ORIGIN}/v1/workspaces/deleted`]);
    expect([restored?.method, restored?.url]).toEqual([
      "POST",
      `${ORIGIN}/v1/workspaces/${WORKSPACE.id}/restore`,
    ]);
  });

  it("rejects responses that do not match the contract", async () => {
    const { fetch } = recordingFetch(() => Response.json([{ ...WORKSPACE, color: "#fff" }]));
    const api = createWorkspacesApi({ origin: ORIGIN, fetch });
    await expect(api.client.list()).rejects.toThrow(
      "Server response output does not match expected schema",
    );
  });

  it("scopes query keys under the Service origin", () => {
    expect(workspacesQueryKeys.list(ORIGIN)).toEqual(["service", ORIGIN, "workspaces", "list"]);
    const api = createWorkspacesApi({
      origin: ORIGIN,
      fetch: () => Promise.reject(new Error("unused")),
    });
    expect(
      api.utils.list.queryOptions({ queryKey: workspacesQueryKeys.list(ORIGIN) }).queryKey,
    ).toEqual(["service", ORIGIN, "workspaces", "list"]);
    expect(workspacesQueryKeys.inbox(ORIGIN)).toEqual(["service", ORIGIN, "workspaces", "inbox"]);
    expect(WORKSPACE_INBOX_POLL_INTERVAL_MS).toBe(60_000);
  });

  it("loads account-level Workspace Inbox items and marks notifications read", async () => {
    const inbox = {
      items: [
        {
          kind: "invitation" as const,
          id: "inv-1",
          workspace: { id: WORKSPACE.id, name: "Payments", color: "tile-1" as const },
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
          workspace: { id: WORKSPACE.id, name: "Payments", color: "tile-1" as const },
          actorName: "Mei",
          createdAt: 150,
        },
      ],
    };
    const replies = [Response.json(inbox), Response.json({ id: "notif-1", readAt: 300 })];
    const { requests, fetch } = recordingFetch(() => replies.shift() ?? Response.error());
    const api = createWorkspacesApi({ origin: ORIGIN, fetch });

    expect(await api.client.inbox.list()).toEqual(inbox);
    expect(await api.client.inbox.markNotificationRead({ notificationId: "notif-1" })).toEqual({
      id: "notif-1",
      readAt: 300,
    });

    const [listReq, readReq] = requests;
    expect([listReq?.method, listReq?.url]).toEqual(["GET", `${ORIGIN}/v1/workspaces/inbox`]);
    expect([readReq?.method, readReq?.url]).toEqual([
      "POST",
      `${ORIGIN}/v1/workspaces/inbox/notifications/notif-1/read`,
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
      workspace: { id: WORKSPACE.id, name: "Payments", color: "tile-2" as const, memberCount: 2 },
      role: "member" as const,
      members: [{ name: "Leen" }],
      expiresAt: 1000,
    };
    const replies = [
      Response.json({ enabled: false }),
      Response.json(enabled),
      Response.json({ ...enabled, token: "lnk_secret-2" }),
      Response.json(preview),
      Response.json({ workspace: WORKSPACE, alreadyMember: false }),
    ];
    const { requests, fetch } = recordingFetch(() => replies.shift() ?? Response.error());
    const api = createWorkspacesApi({ origin: ORIGIN, fetch });

    expect(await api.client.inviteLink.get({ id: WORKSPACE.id })).toEqual({ enabled: false });
    expect(
      await api.client.inviteLink.set({
        id: WORKSPACE.id,
        enabled: true,
        role: "member",
        expires: "7d",
      }),
    ).toEqual(enabled);
    expect(await api.client.inviteLink.reset({ id: WORKSPACE.id })).toEqual({
      ...enabled,
      token: "lnk_secret-2",
    });
    expect(await api.client.inviteLink.preview({ token: "lnk_secret-2" })).toEqual(preview);
    expect(await api.client.inviteLink.join({ token: "lnk_secret-2" })).toEqual({
      workspace: WORKSPACE,
      alreadyMember: false,
    });

    const [getReq, setReq, resetReq, previewReq, joinReq] = requests;
    expect([getReq?.method, getReq?.url]).toEqual([
      "GET",
      `${ORIGIN}/v1/workspaces/${WORKSPACE.id}/invite-link`,
    ]);
    expect([setReq?.method, setReq?.url]).toEqual([
      "PUT",
      `${ORIGIN}/v1/workspaces/${WORKSPACE.id}/invite-link`,
    ]);
    expect([resetReq?.method, resetReq?.url]).toEqual([
      "POST",
      `${ORIGIN}/v1/workspaces/${WORKSPACE.id}/invite-link/reset`,
    ]);
    expect([previewReq?.method, previewReq?.url]).toEqual([
      "POST",
      `${ORIGIN}/v1/workspaces/invite-link/preview`,
    ]);
    expect([joinReq?.method, joinReq?.url]).toEqual([
      "POST",
      `${ORIGIN}/v1/workspaces/invite-link/join`,
    ]);
    expect(workspacesQueryKeys.inviteLink(ORIGIN, WORKSPACE.id)).toEqual([
      "service",
      ORIGIN,
      "workspaces",
      "inviteLink",
      WORKSPACE.id,
    ]);
    expect(workspacesQueryKeys.inviteLinkPreview(ORIGIN, "lnk_secret-2")).toEqual([
      "service",
      ORIGIN,
      "workspaces",
      "inviteLinkPreview",
      "lnk_secret-2",
    ]);
  });

  it("gets, creates, cancels, accepts, and declines Workspace ownership transfers", async () => {
    const transfer = {
      id: "tr-1",
      workspaceId: WORKSPACE.id,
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
      Response.json({ workspace: WORKSPACE }),
      Response.json({ declined: true }),
    ];
    const { requests, fetch } = recordingFetch(() => replies.shift() ?? Response.error());
    const api = createWorkspacesApi({ origin: ORIGIN, fetch });

    expect(await api.client.transfer.get({ id: WORKSPACE.id })).toBeNull();
    expect(await api.client.transfer.create({ id: WORKSPACE.id, toAccountId: "mei" })).toEqual(
      transfer,
    );
    expect(await api.client.transfer.cancel({ id: WORKSPACE.id })).toEqual({ canceled: true });
    expect(await api.client.transfer.accept({ id: WORKSPACE.id, transferId: "tr-1" })).toEqual({
      workspace: WORKSPACE,
    });
    expect(await api.client.transfer.decline({ id: WORKSPACE.id, transferId: "tr-1" })).toEqual({
      declined: true,
    });

    const [getReq, createReq, cancelReq, acceptReq, declineReq] = requests;
    expect([getReq?.method, getReq?.url]).toEqual([
      "GET",
      `${ORIGIN}/v1/workspaces/${WORKSPACE.id}/transfer`,
    ]);
    expect([createReq?.method, createReq?.url]).toEqual([
      "POST",
      `${ORIGIN}/v1/workspaces/${WORKSPACE.id}/transfer`,
    ]);
    expect(await createReq?.json()).toEqual({ toAccountId: "mei" });
    expect([cancelReq?.method, cancelReq?.url]).toEqual([
      "POST",
      `${ORIGIN}/v1/workspaces/${WORKSPACE.id}/transfer/cancel`,
    ]);
    expect([acceptReq?.method, acceptReq?.url]).toEqual([
      "POST",
      `${ORIGIN}/v1/workspaces/${WORKSPACE.id}/transfer/accept`,
    ]);
    expect(await acceptReq?.json()).toEqual({ transferId: "tr-1" });
    expect([declineReq?.method, declineReq?.url]).toEqual([
      "POST",
      `${ORIGIN}/v1/workspaces/${WORKSPACE.id}/transfer/decline`,
    ]);
    expect(workspacesQueryKeys.transfer(ORIGIN, WORKSPACE.id)).toEqual([
      "service",
      ORIGIN,
      "workspaces",
      "transfer",
      WORKSPACE.id,
    ]);
  });
});

describe("workspacesLoadProblem", () => {
  async function listError(response: () => Response): Promise<unknown> {
    const api = createWorkspacesApi({ origin: ORIGIN, fetch: recordingFetch(response).fetch });
    return api.client.list().catch((caught: unknown) => caught);
  }

  it("reports a Service without the Workspace API as unavailable", async () => {
    expect(workspacesLoadProblem(await listError(() => new Response(null, { status: 404 })))).toBe(
      "unavailable",
    );
    expect(
      workspacesLoadProblem(
        await listError(() => Response.json({ error: "not_found" }, { status: 404 })),
      ),
    ).toBe("unavailable");
  });

  it("reports server failures as failed", async () => {
    expect(
      workspacesLoadProblem(await listError(() => new Response("boom", { status: 500 }))),
    ).toBe("failed");
  });

  it("reports a request that never got a response as unreachable", async () => {
    const api = createWorkspacesApi({
      origin: ORIGIN,
      fetch: () => Promise.reject(new TypeError("Failed to fetch")),
    });
    const error: unknown = await api.client.list().catch((caught: unknown) => caught);
    expect(workspacesLoadProblem(error)).toBe("unreachable");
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
    syncInviteLinkSecret(clientA, ORIGIN, WORKSPACE.id, ENABLED_WITH_SECRET);
    syncInviteLinkSecret(clientA, OTHER_ORIGIN, WORKSPACE.id, {
      ...ENABLED_META,
      token: "lnk_other-origin-token",
    });
    expect(syncInviteLinkSecret(clientA, ORIGIN, WORKSPACE.id, ENABLED_META)).toEqual(
      ENABLED_WITH_SECRET,
    );
    expect(syncInviteLinkSecret(clientB, ORIGIN, WORKSPACE.id, ENABLED_META)).toEqual(ENABLED_META);

    // Explicit sign-out cleanup clears only the signed-out origin.
    clearSessionInviteLinkSecrets(clientA, ORIGIN);
    expect(syncInviteLinkSecret(clientA, ORIGIN, WORKSPACE.id, ENABLED_META)).toEqual(ENABLED_META);
    expect(syncInviteLinkSecret(clientA, OTHER_ORIGIN, WORKSPACE.id, ENABLED_META)).toEqual({
      ...ENABLED_META,
      token: "lnk_other-origin-token",
    });

    // Access scope cleanup (`workspacesCleanup`) clears raw tokens for the closed Service origin.
    syncInviteLinkSecret(clientA, ORIGIN, WORKSPACE.id, ENABLED_WITH_SECRET);
    clearAccessQueries(clientA, { kind: "service", origin: ORIGIN }, [], [workspacesCleanup]);
    expect(syncInviteLinkSecret(clientA, ORIGIN, WORKSPACE.id, ENABLED_META)).toEqual(ENABLED_META);

    // Removing the inviteLink query from the QueryClient (as `clearServiceAccountQueries` does) also wipes the secret.
    syncInviteLinkSecret(clientA, ORIGIN, WORKSPACE.id, ENABLED_WITH_SECRET);
    clientA.setQueryData(workspacesQueryKeys.inviteLink(ORIGIN, WORKSPACE.id), ENABLED_WITH_SECRET);
    clientA.removeQueries({ queryKey: workspacesQueryKeys.inviteLink(ORIGIN, WORKSPACE.id) });
    expect(syncInviteLinkSecret(clientA, ORIGIN, WORKSPACE.id, ENABLED_META)).toEqual(ENABLED_META);
  });
});
