import "fake-indexeddb/auto";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer as createSocketServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  clearAllCollabStorage,
  listCollabRevisions,
  openCollabDocument,
  type CollabConnectWebSocket,
  type CollabWebSocket,
} from "@sigo/collab/client";
import { formatTaskDescriptionRoomId } from "@sigo/collab/schema";
import {
  TASK_SYNC_COLLECTIONS,
  createTaskOptimistically,
  tasksCollectionDescriptor,
  updateTaskOptimistically,
} from "@sigo/tasks/client";
import {
  openWorkspaceSyncSession,
  type WorkspaceSyncConnectWebSocket,
  type WorkspaceSyncWebSocket,
} from "@sigo/workspaces/client";
import type { Miniflare } from "miniflare";
import { afterEach, describe, expect, test } from "vitest";
import { z } from "zod";

import { packSelfHost, readPackedWorker, startPackedService } from "./packed-service.ts";

// End-to-end smoke test against the packed single-Worker `apps/self-host` bundle (SIGO-656, ADR-0040, ADR-0059, ADR-0060).
// Proves both `WorkspaceStore` (Task creation, sync, real-time broadcast) and `CollabRoom` (live Yjs collaboration,
// markdown snapshot back-write to `WorkspaceStore`, and Document revision recording) work in self-host deployment.

const WEB_ORIGIN = "https://web.selfhost.test";
const AUTH_SECRET = "sigo-self-host-smoke-secret-0123456789abcdef";

const createdWorkspaceSchema = z.object({
  id: z.string().min(1),
  key: z.string().min(1),
});

interface D1Like {
  prepare(query: string): { bind(...values: unknown[]): { run(): Promise<unknown> } };
}

interface TestAccount {
  readonly accountId: string;
  readonly name: string;
  readonly sessionToken: string;
}

async function freePort(): Promise<number> {
  const server = createSocketServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  server.close();
  if (!address || typeof address === "string") throw new Error("Missing ephemeral port.");
  return address.port;
}

async function seedAccount(d1: D1Like, name: string): Promise<TestAccount> {
  const accountId = randomUUID();
  const sessionToken = randomBytes(24).toString("base64url");
  const now = Date.now();
  await d1
    .prepare(
      "INSERT INTO accounts (id, name, email, email_verified, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?)",
    )
    .bind(accountId, name, `${accountId}@selfhost.test`, now, now)
    .run();
  await d1
    .prepare(
      "INSERT INTO account_sessions (id, account_id, token, expires_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
    )
    .bind(randomUUID(), accountId, sessionToken, now + 7 * 24 * 60 * 60 * 1000, now, now)
    .run();
  return { accountId, name, sessionToken };
}

async function addMember(
  origin: URL,
  workspaceId: string,
  member: TestAccount,
  owner: TestAccount,
) {
  const headers = (account: TestAccount) => ({
    Authorization: "Bearer " + account.sessionToken,
    "Content-Type": "application/json",
  });
  const link = await fetch(new URL("/v1/workspaces/" + workspaceId + "/invite-link", origin), {
    method: "PUT",
    headers: headers(owner),
    body: JSON.stringify({ enabled: true, role: "member", expires: "7d" }),
  });
  expect(link.status).toBe(200);
  const { token } = z.object({ token: z.string() }).parse(await link.json());
  const join = await fetch(new URL("/v1/workspaces/invite-link/join", origin), {
    method: "POST",
    headers: headers(member),
    body: JSON.stringify({ token }),
  });
  expect(join.status).toBe(200);
}

function createMiniflareSyncConnector(
  worker: Miniflare,
  origin: URL,
): WorkspaceSyncConnectWebSocket {
  return async (wsUrl, protocols, headers) => {
    const parsed = new URL(wsUrl);
    const response = await worker.dispatchFetch(
      new URL(parsed.pathname + parsed.search, origin).href,
      {
        headers: {
          Upgrade: "websocket",
          Origin: WEB_ORIGIN,
          "Sec-WebSocket-Protocol": protocols.join(", "),
          ...headers,
        },
      },
    );
    if (response.status !== 101 || !response.webSocket) {
      throw new Error(`WorkspaceStore WS upgrade failed: HTTP ${String(response.status)}`);
    }
    const raw = response.webSocket;
    raw.accept();
    let open = true;
    raw.addEventListener("close", () => {
      open = false;
    });
    const adapted: WorkspaceSyncWebSocket = {
      get readyState() {
        return open ? 1 : 3;
      },
      send(data) {
        raw.send(typeof data === "string" ? data : new Uint8Array(data as ArrayBuffer));
      },
      close(code, reason) {
        open = false;
        raw.close(code, reason);
      },
      addEventListener(type, listener) {
        if (type === "message" || type === "close" || type === "error") {
          raw.addEventListener(type, listener as EventListener);
        }
      },
      removeEventListener(type, listener) {
        if (type === "message" || type === "close" || type === "error") {
          raw.removeEventListener(type, listener as EventListener);
        }
      },
    };
    return adapted;
  };
}

function createMiniflareCollabConnector(worker: Miniflare, origin: URL): CollabConnectWebSocket {
  return async (wsUrl, protocols, headers) => {
    const parsed = new URL(wsUrl);
    const response = await worker.dispatchFetch(
      new URL(parsed.pathname + parsed.search, origin).href,
      {
        headers: {
          Upgrade: "websocket",
          Origin: WEB_ORIGIN,
          "Sec-WebSocket-Protocol": protocols.join(", "),
          ...headers,
        },
      },
    );
    if (response.status !== 101 || !response.webSocket) {
      throw new Error(`CollabRoom WS upgrade failed: HTTP ${String(response.status)}`);
    }
    const raw = response.webSocket;
    raw.accept();
    let open = true;
    raw.addEventListener("close", () => {
      open = false;
    });
    const adapted: CollabWebSocket = {
      get readyState() {
        return open ? 1 : 3;
      },
      send(data) {
        if (typeof data === "string" || data instanceof ArrayBuffer) {
          raw.send(data);
        } else {
          const copy = new Uint8Array(data.byteLength);
          copy.set(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
          raw.send(copy);
        }
      },
      close(code, reason) {
        open = false;
        raw.close(code, reason);
      },
      addEventListener(type, listener) {
        if (type === "message" || type === "close" || type === "error") {
          raw.addEventListener(type, listener as EventListener);
        }
      },
    };
    return adapted;
  };
}

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).toReversed()) {
    await fn();
  }
  await clearAllCollabStorage();
});

describe("self-host single-Worker Workspace Tasks smoke", () => {
  test("WorkspaceStore sync/broadcast and CollabRoom Yjs collab + snapshot back-write work in the packed bundle", async () => {
    const root = mkdtempSync(join(tmpdir(), "sigo-self-host-tasks-"));
    cleanups.push(() => rmSync(root, { recursive: true, force: true }));

    const bundleDir = await packSelfHost(join(root, "bundle"));
    const artifact = readPackedWorker(bundleDir);
    const port = await freePort();
    const origin = new URL(`http://127.0.0.1:${String(port)}`);
    const controller = new AbortController();
    cleanups.push(() => controller.abort());

    const worker = await startPackedService({
      artifact,
      persistTo: join(root, "persist"),
      origin,
      webOrigin: WEB_ORIGIN,
      authSecret: AUTH_SECRET,
      bindings: {
        GITHUB_CLIENT_ID: "test-github",
        GITHUB_CLIENT_SECRET: "test-only",
      },
      outbound: () => new Response(null, { status: 599 }),
      signal: controller.signal,
    });
    cleanups.push(() => worker.dispose());

    const d1 = await worker.getD1Database("DB");
    const owner = await seedAccount(d1, "Leen");
    const member = await seedAccount(d1, "Mei");

    // 1. Create a Workspace through the packed single-Worker HTTP API.
    const createdRes = await fetch(new URL("/v1/workspaces", origin), {
      method: "POST",
      headers: {
        Authorization: `Bearer ${owner.sessionToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        name: "Self-Host Payments",
        key: "PAY",
        address: "payments",
        color: "tile-1",
      }),
    });
    expect(createdRes.status).toBe(201);
    const workspace = createdWorkspaceSchema.parse(await createdRes.json());
    await addMember(origin, workspace.id, member, owner);

    // 2. Open two WorkspaceStore sync sessions over the packed Worker's WebSocket endpoint.
    const syncConnector = createMiniflareSyncConnector(worker, origin);
    const ownerSync = openWorkspaceSyncSession({
      workspaceId: workspace.id,
      serviceOrigin: origin.origin,
      getToken: () => owner.sessionToken,
      collections: TASK_SYNC_COLLECTIONS,
      connectWebSocket: syncConnector,
      indexedDB: null,
      broadcastChannel: null,
    });
    const memberSync = openWorkspaceSyncSession({
      workspaceId: workspace.id,
      serviceOrigin: origin.origin,
      getToken: () => member.sessionToken,
      collections: TASK_SYNC_COLLECTIONS,
      connectWebSocket: syncConnector,
      indexedDB: null,
      broadcastChannel: null,
    });
    cleanups.push(() => {
      ownerSync.close();
      memberSync.close();
    });

    await Promise.all([ownerSync.ready, memberSync.ready]);

    // Owner creates a Task -> confirmed PAY-1 and broadcast to Member in real time.
    const createdHandle = createTaskOptimistically(ownerSync, {
      title: "Verify self-host single Worker",
      priority: "high",
      assignee: { kind: "member", accountId: owner.accountId },
      actorAccountId: owner.accountId,
    });
    const confirmedTask = await createdHandle.confirmed;
    expect(confirmedTask.identifier).toBe("PAY-1");

    const memberTasks = memberSync.getCollection(tasksCollectionDescriptor);
    await expect
      .poll(() => memberTasks.get(confirmedTask.id)?.identifier, { timeout: 5_000 })
      .toBe("PAY-1");

    // Owner updates priority -> Member receives delta broadcast.
    await updateTaskOptimistically(ownerSync, {
      id: confirmedTask.id,
      priority: "urgent",
    }).confirmed;
    await expect
      .poll(() => memberTasks.get(confirmedTask.id)?.priority, { timeout: 5_000 })
      .toBe("urgent");

    // 3. Open two CollabRoom Yjs sessions against the same packed Worker -> live sync + markdown back-write!
    const roomId = formatTaskDescriptionRoomId(confirmedTask.id);
    const collabConnector = createMiniflareCollabConnector(worker, origin);
    const ownerDoc = openCollabDocument({
      workspaceId: workspace.id,
      roomId,
      serviceOrigin: origin.origin,
      getToken: () => owner.sessionToken,
      user: { name: owner.name, accountId: owner.accountId },
      persistence: false,
      connectWebSocket: collabConnector,
    });
    const memberDoc = openCollabDocument({
      workspaceId: workspace.id,
      roomId,
      serviceOrigin: origin.origin,
      getToken: () => member.sessionToken,
      user: { name: member.name, accountId: member.accountId },
      persistence: false,
      connectWebSocket: collabConnector,
    });
    cleanups.push(async () => {
      await ownerDoc.destroy();
      await memberDoc.destroy();
    });

    await Promise.all([ownerDoc.synced, memberDoc.synced]);

    ownerDoc.appendParagraph("Self-host CollabRoom edit from Leen.");
    await expect
      .poll(() => memberDoc.getMarkdown(), { timeout: 5_000 })
      .toContain("Self-host CollabRoom edit from Leen.");

    memberDoc.appendParagraph("Concurrent reply from Mei.");
    await expect
      .poll(() => ownerDoc.getMarkdown(), { timeout: 5_000 })
      .toContain("Concurrent reply from Mei.");

    // Close both collab sessions so CollabRoom writes the derived markdown snapshot back to WorkspaceStore
    // and closes Revision 1 cleanly.
    await ownerDoc.destroy();
    await memberDoc.destroy();

    await expect
      .poll(() => memberTasks.get(confirmedTask.id)?.descriptionMarkdown ?? "", { timeout: 10_000 })
      .toContain("Self-host CollabRoom edit from Leen.");
    expect(memberTasks.get(confirmedTask.id)?.descriptionMarkdown).toContain(
      "Concurrent reply from Mei.",
    );

    const { revisions } = await listCollabRevisions({
      workspaceId: workspace.id,
      roomId,
      serviceOrigin: origin.origin,
      getToken: () => owner.sessionToken,
    });
    expect(revisions.length).toBeGreaterThanOrEqual(1);
    expect(revisions[0]?.editors).toEqual(
      expect.arrayContaining([
        { kind: "member", accountId: owner.accountId, name: "Leen" },
        { kind: "member", accountId: member.accountId, name: "Mei" },
      ]),
    );
  });
});
