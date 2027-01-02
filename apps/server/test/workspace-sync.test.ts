// Seam 1: built sigo-server + real Durable Object SQLite (WorkspaceStore) + real D1 in Miniflare,
// driven through two headless sync clients (`@sigo/workspaces/client` + `@sigo/tasks/client`).
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  collabRoomPath,
  COLLAB_ROOM_PROTOCOL,
  formatTaskDescriptionRoomId,
  workspaceAttachmentPath,
  workspaceAttachmentUploadPath,
  workspaceAttachmentUploadResponseSchema,
} from "@sigo/collab/schema";
import {
  createFollowers,
  followersCollectionDescriptor,
  setFollowingOptimistically,
} from "@sigo/comments/client";
import {
  createTaskOptimistically,
  deleteTaskOptimistically,
  tasksCollectionDescriptor,
} from "@sigo/tasks/client";
import { CREATE_TASK_MUTATION, createTaskResultSchema } from "@sigo/tasks/contract";
import {
  createProjectOptimistically,
  projectsCollectionDescriptor,
  openWorkspaceSyncSession,
  type WorkspaceSyncConnectWebSocket,
  type WorkspaceSyncWebSocket,
} from "@sigo/workspaces/client";
import {
  WORKSPACE_SYNC_CONTRACT_HEADER,
  WORKSPACE_SYNC_PROTOCOL,
  workspaceSyncPath,
  workspaceSyncRpcBasePath,
} from "@sigo/workspaces/contract";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";

import { createTestAccount, seedSigningKey, signWithTestKey } from "./accounts.ts";
import { grantRpc } from "./grant-fixtures.ts";
import { startService, type TestService } from "./service.ts";
import { getWorkspace, headers, listMembers } from "./workspace-members-helpers.ts";
import { addWorkspaceMember } from "./workspaces.ts";

let activeService: TestService | undefined;
const tempDirs: string[] = [];

afterEach(async () => {
  await activeService?.dispose();
  activeService = undefined;
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

function createMiniflareConnector(
  service: TestService,
  options?: { readonly origin?: string; readonly useSubprotocolOnly?: boolean },
): WorkspaceSyncConnectWebSocket {
  return async (wsUrl, protocols, headers) => {
    const parsed = new URL(wsUrl);
    const requestHeaders: Record<string, string> = {
      Upgrade: "websocket",
      ...(options?.origin !== undefined && { Origin: options.origin }),
      ...(options?.useSubprotocolOnly
        ? { "Sec-WebSocket-Protocol": protocols.join(", ") }
        : {
            "Sec-WebSocket-Protocol": protocols.join(", "),
            ...headers,
          }),
    };
    const response = await service.dispatchApi(`${parsed.pathname}${parsed.search}`, {
      headers: requestHeaders,
    });
    if (response.status !== 101 || !response.webSocket) {
      throw new Error(`WebSocket upgrade failed with status ${String(response.status)}`);
    }
    const raw = response.webSocket;
    raw.accept();
    let open = true;
    raw.addEventListener("close", () => {
      open = false;
    });
    const addEventListener: WorkspaceSyncWebSocket["addEventListener"] = (
      type,
      listener,
      listenerOptions,
    ) => {
      if (!listener) return;
      const invoke = (event: unknown) => {
        if (typeof listener === "function") Reflect.apply(listener, null, [event]);
        else Reflect.apply(listener.handleEvent, listener, [event]);
      };
      if (type === "message") {
        raw.addEventListener("message", invoke, listenerOptions);
      } else if (type === "close") {
        raw.addEventListener("close", invoke, listenerOptions);
      } else if (type === "error") {
        raw.addEventListener("error", invoke, listenerOptions);
      }
    };
    const adapted: WorkspaceSyncWebSocket = {
      get readyState() {
        return open ? 1 : 3;
      },
      send(data) {
        if (typeof data === "string") {
          raw.send(data);
        } else if (data instanceof ArrayBuffer) {
          raw.send(data);
        } else if (ArrayBuffer.isView(data)) {
          const copy = new Uint8Array(data.byteLength);
          copy.set(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
          raw.send(copy);
        }
      },
      close(code, reason) {
        open = false;
        raw.close(code, reason);
      },
      addEventListener,
      removeEventListener() {
        // Test adapter relies on socket close to release listeners.
      },
    };
    return adapted;
  };
}

function createMiniflareFetch(service: TestService): typeof globalThis.fetch {
  return async (input, init) => {
    const req = input instanceof Request ? input : new Request(input, init);
    const url = new URL(req.url);
    const headers: Record<string, string> = {};
    req.headers.forEach((value, key) => {
      headers[key] = value;
    });
    const body = req.method === "GET" || req.method === "HEAD" ? undefined : await req.text();
    return service.fetch(`${url.pathname}${url.search}`, {
      method: req.method,
      headers,
      ...(body !== undefined && { body }),
    });
  };
}

const createdWorkspaceSchema = z.object({
  id: z.string(),
  key: z.string(),
  version: z.number().int(),
});

async function createWorkspaceViaApi(
  service: TestService,
  token: string,
  input: { name: string; key: string; color?: string },
) {
  const response = await service.fetch("/v1/workspaces", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      name: input.name,
      key: input.key,
      address: input.key.toLowerCase(),
      color: input.color ?? "tile-1",
    }),
  });
  expect(response.status).toBe(201);
  return createdWorkspaceSchema.parse(await response.json());
}

async function joinMemberViaInviteLink(
  service: TestService,
  ownerToken: string,
  memberToken: string,
  workspaceId: string,
  role: "member" | "guest" = "member",
) {
  const setLink = await service.fetch(`/v1/workspaces/${workspaceId}/invite-link`, {
    method: "PUT",
    headers: {
      Authorization: `Bearer ${ownerToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ enabled: true, role, expires: "7d" }),
  });
  expect(setLink.status).toBe(200);
  const { token } = z.object({ token: z.string() }).parse(await setLink.json());

  const join = await service.fetch("/v1/workspaces/invite-link/join", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${memberToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ token }),
  });
  expect(join.status).toBe(200);
}

describe("WorkspaceStore sync protocol (Seam 1)", () => {
  it("optimistically creates a title-only Task with pending number, confirms PAY-1, and broadcasts to a second headless client within 1s", async () => {
    const service = await startService();
    activeService = service;
    const d1 = await service.d1();

    const alice = await createTestAccount(d1, { name: "Alice", email: "alice@example.com" });
    const bob = await createTestAccount(d1, { name: "Bob", email: "bob@example.com" });

    const workspace = await createWorkspaceViaApi(service, alice.sessionToken, {
      name: "Payments",
      key: "PAY",
    });
    await joinMemberViaInviteLink(service, alice.sessionToken, bob.sessionToken, workspace.id);

    const sessionA = openWorkspaceSyncSession({
      workspaceId: workspace.id,
      serviceOrigin: service.origin.origin,
      getToken: () => alice.sessionToken,
      collections: [tasksCollectionDescriptor],
      connectWebSocket: createMiniflareConnector(service, {
        origin: service.webOrigin,
        useSubprotocolOnly: true,
      }),
      fetch: createMiniflareFetch(service),
    });
    const sessionB = openWorkspaceSyncSession({
      workspaceId: workspace.id,
      serviceOrigin: service.origin.origin,
      getToken: () => bob.sessionToken,
      collections: [tasksCollectionDescriptor],
      connectWebSocket: createMiniflareConnector(service),
      fetch: createMiniflareFetch(service),
    });

    try {
      await Promise.all([sessionA.ready, sessionB.ready]);

      const tasksA = sessionA.getCollection(tasksCollectionDescriptor);
      const tasksB = sessionB.getCollection(tasksCollectionDescriptor);

      const handle = createTaskOptimistically(sessionA, {
        title: "Ship sync kernel",
        actorAccountId: alice.accountId,
      });

      // Immediately visible locally on Client A with pending number before confirmation.
      expect(tasksA.get(handle.id)).toMatchObject({
        id: handle.id,
        title: "Ship sync kernel",
        number: null,
        identifier: null,
      });

      const startedBroadcastAt = Date.now();
      const confirmed = await handle.confirmed;
      expect(confirmed.number).toBe(1);
      expect(confirmed.identifier).toBe("PAY-1");
      expect(tasksA.get(handle.id)).toMatchObject({
        id: handle.id,
        number: 1,
        identifier: "PAY-1",
        title: "Ship sync kernel",
      });

      // Client B receives the broadcast without pulling, within 1 second.
      await expect
        .poll(() => tasksB.get(handle.id), { timeout: 1_000, interval: 10 })
        .toMatchObject({
          id: handle.id,
          number: 1,
          identifier: "PAY-1",
          title: "Ship sync kernel",
        });
      expect(Date.now() - startedBroadcastAt).toBeLessThan(1_000);
    } finally {
      sessionA.close();
      sessionB.close();
    }
  });

  it("assigns monotonic non-reused numbers under concurrent creates and deduplicates repeated mutationId across WS and HTTP", async () => {
    const service = await startService();
    activeService = service;
    const d1 = await service.d1();

    const alice = await createTestAccount(d1, { name: "Alice", email: "alice@example.com" });
    const bob = await createTestAccount(d1, { name: "Bob", email: "bob@example.com" });

    const workspace = await createWorkspaceViaApi(service, alice.sessionToken, {
      name: "Core",
      key: "COR",
    });
    await joinMemberViaInviteLink(service, alice.sessionToken, bob.sessionToken, workspace.id);

    const sessionA = openWorkspaceSyncSession({
      workspaceId: workspace.id,
      serviceOrigin: service.origin.origin,
      getToken: () => alice.sessionToken,
      collections: [tasksCollectionDescriptor],
      connectWebSocket: createMiniflareConnector(service),
      fetch: createMiniflareFetch(service),
    });
    const sessionB = openWorkspaceSyncSession({
      workspaceId: workspace.id,
      serviceOrigin: service.origin.origin,
      getToken: () => bob.sessionToken,
      collections: [tasksCollectionDescriptor],
      connectWebSocket: createMiniflareConnector(service),
      fetch: createMiniflareFetch(service),
    });

    try {
      await Promise.all([sessionA.ready, sessionB.ready]);

      // 10 concurrent creates across both members -> unique contiguous 1..10.
      const handles = Array.from({ length: 10 }, (_, index) =>
        createTaskOptimistically(index % 2 === 0 ? sessionA : sessionB, {
          title: `Concurrent task ${String(index + 1)}`,
        }),
      );
      const created = await Promise.all(handles.map((h) => h.confirmed));
      const numbers = created.map((task) => task.number).sort((a, b) => (a ?? 0) - (b ?? 0));
      expect(numbers).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);

      // Delete task #10 and create another -> gets #11 (never reuses #10).
      const tenth = created.find((t) => t.number === 10);
      expect(tenth).toBeDefined();
      await deleteTaskOptimistically(sessionA, { id: tenth!.id });

      const eleventh = await createTaskOptimistically(sessionA, { title: "After delete" })
        .confirmed;
      expect(eleventh.number).toBe(11);
      expect(eleventh.identifier).toBe("COR-11");

      // Idempotency: send the same mutationId over WebSocket twice AND over HTTP route -> executes once, same result.
      const idempotentMutation = {
        mutationId: "idem-mut-1",
        type: CREATE_TASK_MUTATION,
        payload: { id: "task-idem-1", title: "Idempotent task" },
      };
      const firstAck = await sessionA.mutate(idempotentMutation);
      const secondWsAck = await sessionA.mutate(idempotentMutation);
      const thirdHttpAck = await sessionA.mutateOverHttp(idempotentMutation);

      expect(firstAck.deduplicated).toBe(false);
      expect(secondWsAck.deduplicated).toBe(true);
      expect(thirdHttpAck.deduplicated).toBe(true);
      expect(secondWsAck.seq).toBe(firstAck.seq);
      expect(thirdHttpAck.seq).toBe(firstAck.seq);
      expect(createTaskResultSchema.parse(firstAck.result).task.number).toBe(12);
      expect(secondWsAck.result).toEqual(firstAck.result);
      expect(thirdHttpAck.result).toEqual(firstAck.result);

      // Fresh HTTP-only mutation (not via WS) also works and broadcasts to connected WS clients.
      const httpOnlyAck = await sessionA.mutateOverHttp({
        mutationId: "http-only-mut",
        type: CREATE_TASK_MUTATION,
        payload: { id: "task-http-1", title: "Created over HTTP" },
      });
      expect(createTaskResultSchema.parse(httpOnlyAck.result).task.identifier).toBe("COR-13");
      await expect
        .poll(() => sessionB.getCollection(tasksCollectionDescriptor).get("task-http-1"))
        .toMatchObject({ identifier: "COR-13", title: "Created over HTTP" });
    } finally {
      sessionA.close();
      sessionB.close();
    }
  });

  it("answers non-members identically to nonexistent Workspaces on WS and HTTP, enforces Guest read-only, and accepts Desktop Account JWTs", async () => {
    const service = await startService();
    activeService = service;
    const d1 = await service.d1();

    const owner = await createTestAccount(d1, { name: "Owner", email: "owner@example.com" });
    const guest = await createTestAccount(d1, { name: "Guest", email: "guest@example.com" });
    const outsider = await createTestAccount(d1, {
      name: "Outsider",
      email: "outsider@example.com",
    });
    await seedSigningKey(d1);

    const workspace = await createWorkspaceViaApi(service, owner.sessionToken, {
      name: "Secret",
      key: "SEC",
    });
    await joinMemberViaInviteLink(
      service,
      owner.sessionToken,
      guest.sessionToken,
      workspace.id,
      "guest",
    );

    // 1. Non-member vs nonexistent Workspace over WebSocket upgrade -> identical status & body.
    const wsNonMember = await service.dispatchApi(workspaceSyncPath(workspace.id), {
      headers: {
        Upgrade: "websocket",
        "Sec-WebSocket-Protocol": `${WORKSPACE_SYNC_PROTOCOL}, ${outsider.sessionToken}`,
      },
    });
    const wsMissing = await service.dispatchApi(
      workspaceSyncPath("01999999-9999-7999-8999-999999999999"),
      {
        headers: {
          Upgrade: "websocket",
          "Sec-WebSocket-Protocol": `${WORKSPACE_SYNC_PROTOCOL}, ${outsider.sessionToken}`,
        },
      },
    );
    expect(wsNonMember.status).toBe(404);
    expect(wsMissing.status).toBe(404);
    expect(await wsNonMember.text()).toBe(await wsMissing.text());

    // 2. Non-member vs nonexistent Workspace over HTTP oRPC mutate -> identical status & body.
    const body = JSON.stringify({
      json: {
        mutationId: "m-outsider",
        type: CREATE_TASK_MUTATION,
        payload: { id: "t-out", title: "Should fail" },
      },
    });
    const httpNonMember = await service.fetch(`${workspaceSyncRpcBasePath(workspace.id)}/mutate`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${outsider.sessionToken}`,
        "Content-Type": "application/json",
      },
      body,
    });
    const httpMissing = await service.fetch(
      `${workspaceSyncRpcBasePath("01999999-9999-7999-8999-999999999999")}/mutate`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${outsider.sessionToken}`,
          "Content-Type": "application/json",
        },
        body,
      },
    );
    expect(httpNonMember.status).toBe(404);
    expect(httpMissing.status).toBe(404);
    expect(await httpNonMember.text()).toBe(await httpMissing.text());

    // 3. Guest can connect & observe, but mutation is refused with GUEST_READ_ONLY (403).
    const guestSession = openWorkspaceSyncSession({
      workspaceId: workspace.id,
      serviceOrigin: service.origin.origin,
      getToken: () => guest.sessionToken,
      collections: [tasksCollectionDescriptor],
      connectWebSocket: createMiniflareConnector(service),
      fetch: createMiniflareFetch(service),
    });

    // 4. Owner authenticates with a Desktop Account JWT (verified via accounts.verifyAccountToken).
    const desktopJwt = await signWithTestKey(
      {
        sub: owner.accountId,
        iss: service.origin.origin,
        aud: service.origin.origin,
        exp: Math.floor(Date.now() / 1000) + 600,
      },
      "JWT",
    );
    const jwtSession = openWorkspaceSyncSession({
      workspaceId: workspace.id,
      serviceOrigin: service.origin.origin,
      getToken: () => desktopJwt,
      collections: [tasksCollectionDescriptor],
      connectWebSocket: createMiniflareConnector(service, {
        origin: "sigo-app://web",
        useSubprotocolOnly: true,
      }),
      fetch: createMiniflareFetch(service),
    });

    try {
      await Promise.all([guestSession.ready, jwtSession.ready]);
      expect(guestSession.getRole()).toBe("guest");
      expect(jwtSession.getRole()).toBe("owner");

      await expect(
        createTaskOptimistically(guestSession, { title: "Guest cannot write" }).confirmed,
      ).rejects.toThrow(/only view and comment/);
      expect(guestSession.getCollection(tasksCollectionDescriptor).list()).toEqual([]);

      const created = await createTaskOptimistically(jwtSession, {
        title: "Desktop JWT write",
      }).confirmed;
      expect(created.identifier).toBe("SEC-1");
      await expect
        .poll(() => guestSession.getCollection(tasksCollectionDescriptor).get(created.id))
        .toMatchObject({ identifier: "SEC-1", title: "Desktop JWT write" });
    } finally {
      guestSession.close();
      jwtSession.close();
    }
  });

  it("revokes a paused Member's live and reconnecting sessions while preserving membership", async () => {
    const service = await startService();
    activeService = service;
    const d1 = await service.d1();
    const owner = await createTestAccount(d1);
    const member = await createTestAccount(d1, { name: "Leen" });
    const { id } = await createWorkspaceViaApi(service, owner.sessionToken, {
      name: "Roster",
      key: "RST",
    });
    await addWorkspaceMember(d1, id, member);
    const pause = (applied: boolean, subject = member.accountId) =>
      grantRpc(d1, id, "setMemberPaused", { subject, applied });
    const reasons: string[] = [];
    const connect = () =>
      openWorkspaceSyncSession({
        workspaceId: id,
        serviceOrigin: service.origin.origin,
        getToken: () => member.sessionToken,
        collections: [
          tasksCollectionDescriptor,
          projectsCollectionDescriptor,
          followersCollectionDescriptor,
        ],
        connectWebSocket: createMiniflareConnector(service),
        fetch: createMiniflareFetch(service),
        onAccessRevoked: (reason) => reasons.push(reason),
      });
    const session = connect();
    try {
      await session.ready;
      const task = await createTaskOptimistically(session, {
        title: "Before pause",
        assignee: { kind: "member", accountId: member.accountId },
      }).confirmed;
      const project = await createProjectOptimistically(
        session,
        {
          id: crypto.randomUUID(),
          name: "Payments",
          leadAccountId: member.accountId,
        },
        member.accountId,
      ).confirmed;
      await setFollowingOptimistically(session, {
        subject: { kind: "task", id: task.id },
        following: true,
        accountId: member.accountId,
      });
      const events = () =>
        service
          .fetch(`/v1/workspaces/${id}/members/events`, {
            headers: headers(owner.sessionToken),
          })
          .then((res) => res.json());
      const before = await events();
      const room = () =>
        service.dispatchApi(collabRoomPath(id, formatTaskDescriptionRoomId(task.id)), {
          headers: {
            Upgrade: "websocket",
            "Sec-WebSocket-Protocol": `${COLLAB_ROOM_PROTOCOL}, ${member.sessionToken}`,
          },
        });
      const { webSocket } = await room();
      if (!webSocket) throw new Error("Missing collaboration room");
      webSocket.accept();
      const closed = new Promise<string>((resolve) =>
        webSocket.addEventListener("close", (e) => resolve(e.reason)),
      );
      const file = await service.dispatchApi(workspaceAttachmentUploadPath(id), {
        method: "POST",
        headers: {
          Authorization: `Bearer ${member.sessionToken}`,
          "Content-Type": "text/plain",
          "Content-Length": "4",
        },
        body: "test",
      });
      const { id: attachmentId } = workspaceAttachmentUploadResponseSchema.parse(await file.json());
      const download = () =>
        service.fetch(workspaceAttachmentPath(id, attachmentId), {
          headers: headers(member.sessionToken),
        });
      expect((await download()).status).toBe(200);
      expect(await pause(true, owner.accountId)).toBe("false");
      expect(await pause(true)).toBe("true");
      await expect.poll(() => session.getStatus()).toBe("revoked");
      await expect(closed).resolves.toBe("member_paused");
      expect((await room()).status).toBe(404);
      expect((await download()).status).toBe(404);
      const pull = (version: number) =>
        service.fetch(workspaceSyncRpcBasePath(id) + "/pull", {
          method: "POST",
          headers: {
            ...headers(member.sessionToken),
            [WORKSPACE_SYNC_CONTRACT_HEADER]: String(version),
            "x-sigo-recovery-generation": "1",
          },
          body: JSON.stringify({ json: { sinceSeq: 0, recoveryGeneration: 1 } }),
        });
      for (const version of [7, 8]) {
        expect(await (await pull(version)).json()).toMatchObject({
          json: { code: "MEMBER_PAUSED", status: 404 },
        });
      }
      expect(await (await pull(6)).json()).toMatchObject({
        json: { code: "NOT_FOUND", status: 404 },
      });
      expect(reasons).toEqual(["member_paused"]);
      expect(session.getCollection(tasksCollectionDescriptor).list()).toEqual([]);
      const denied = await getWorkspace(service, member, id);
      expect(denied.status).toBe(404);
      expect(await denied.json()).toMatchObject({ code: "MEMBER_PAUSED" });
      expect((await listMembers(service, member, id)).status).toBe(404);
      expect(await (await listMembers(service, owner, id)).json()).toContainEqual(
        expect.objectContaining({ accountId: member.accountId, name: "Leen", role: "member" }),
      );
      const offline = connect();
      try {
        await expect.poll(() => offline.getStatus()).toBe("revoked");
        expect(reasons).toEqual(["member_paused", "member_paused"]);
      } finally {
        offline.close();
      }
      const observer = openWorkspaceSyncSession({
        workspaceId: id,
        serviceOrigin: service.origin.origin,
        getToken: () => owner.sessionToken,
        collections: [tasksCollectionDescriptor, projectsCollectionDescriptor],
        connectWebSocket: createMiniflareConnector(service),
        fetch: createMiniflareFetch(service),
      });
      try {
        await observer.ready;
        expect(observer.getCollection(tasksCollectionDescriptor).get(task.id)).toMatchObject({
          assignee: { kind: "member", accountId: member.accountId },
        });
        expect(await pause(false)).toBe("true");
        const restored = connect();
        try {
          await restored.ready;
          expect(await events()).toEqual(before);
          expect(
            restored.getCollection(projectsCollectionDescriptor).get(project.id),
          ).toMatchObject({
            leadAccountId: member.accountId,
          });
          const followers = createFollowers(restored, { kind: "task", id: task.id });
          const unsubscribe = followers.subscribe(() => undefined);
          try {
            await expect
              .poll(() => followers.getState().accountIds.has(member.accountId))
              .toBe(true);
          } finally {
            unsubscribe();
          }
          expect(restored.getCollection(tasksCollectionDescriptor).get(task.id)).toMatchObject({
            assignee: { kind: "member", accountId: member.accountId },
          });
        } finally {
          restored.close();
        }
        expect(await pause(true)).toBe("true");
        const removed = await service.fetch(`/v1/workspaces/${id}/members/${member.accountId}`, {
          method: "DELETE",
          headers: headers(owner.sessionToken),
        });
        expect(removed.status).toBe(200);
        await expect
          .poll(() => observer.getCollection(tasksCollectionDescriptor).get(task.id)?.assignee)
          .toBeNull();
        await expect
          .poll(
            () =>
              observer.getCollection(projectsCollectionDescriptor).get(project.id)?.leadAccountId,
          )
          .toBeNull();
        expect(await pause(false)).toBe("false");
      } finally {
        observer.close();
      }
    } finally {
      session.close();
    }
  });

  it("closes a removed member's connection before the API returns and self-heals from D1 when DO lags behind roster_version", async () => {
    const persistRoot = mkdtempSync(join(tmpdir(), "sigo-ws-sync-"));
    tempDirs.push(persistRoot);
    const service = await startService({ persistRoot });
    activeService = service;
    const d1 = await service.d1();

    const owner = await createTestAccount(d1, { name: "Owner", email: "owner@example.com" });
    const member = await createTestAccount(d1, { name: "Member", email: "member@example.com" });
    const directMember = await createTestAccount(d1, {
      name: "Direct",
      email: "direct@example.com",
    });

    const workspace = await createWorkspaceViaApi(service, owner.sessionToken, {
      name: "Roster",
      key: "RST",
    });
    await joinMemberViaInviteLink(service, owner.sessionToken, member.sessionToken, workspace.id);

    const memberSession = openWorkspaceSyncSession({
      workspaceId: workspace.id,
      serviceOrigin: service.origin.origin,
      getToken: () => member.sessionToken,
      collections: [tasksCollectionDescriptor],
      connectWebSocket: createMiniflareConnector(service),
      fetch: createMiniflareFetch(service),
    });

    try {
      await memberSession.ready;
      const created = await createTaskOptimistically(memberSession, {
        title: "Before removal",
      }).confirmed;
      expect(created.identifier).toBe("RST-1");

      let revoked = false;
      memberSession.subscribe(() => {
        if (memberSession.getStatus() === "revoked") revoked = true;
      });

      // Owner removes member via API: roster push and socket close finish BEFORE API returns 200.
      const removeRes = await service.fetch(
        `/v1/workspaces/${workspace.id}/members/${member.accountId}`,
        {
          method: "DELETE",
          headers: { Authorization: `Bearer ${owner.sessionToken}` },
        },
      );
      expect(removeRes.status).toBe(200);

      await expect.poll(() => revoked, { timeout: 2_000 }).toBe(true);
      expect(memberSession.getCollection(tasksCollectionDescriptor).list()).toEqual([]);

      // Commit membership evidence without pushing to the store,
      // plus restart the Worker so the DO wakes cold and self-heals from D1.
      await addWorkspaceMember(d1, workspace.id, directMember, {
        role: "member",
        invitedBy: owner,
      });

      await service.restart();

      // Direct member connects after restart -> DO self-heals roster from D1 and serves existing RST-1!
      const directSession = openWorkspaceSyncSession({
        workspaceId: workspace.id,
        serviceOrigin: service.origin.origin,
        getToken: () => directMember.sessionToken,
        collections: [tasksCollectionDescriptor],
        connectWebSocket: createMiniflareConnector(service),
        fetch: createMiniflareFetch(service),
      });
      try {
        await directSession.ready;
        expect(
          directSession.getCollection(tasksCollectionDescriptor).get(created.id),
        ).toMatchObject({
          identifier: "RST-1",
          title: "Before removal",
        });
        const second = await createTaskOptimistically(directSession, {
          title: "After self-heal",
        }).confirmed;
        expect(second.identifier).toBe("RST-2");
      } finally {
        directSession.close();
      }
    } finally {
      memberSession.close();
    }
  });
});
