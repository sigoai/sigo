import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { implement } from "@orpc/server";
import { RPCHandler as FetchRPCHandler } from "@orpc/server/fetch";
import { RPCHandler as WsRPCHandler } from "@orpc/server/ws";
import { generatePersonalAccessToken } from "@sigo/accounts/contract";
import { openNodeSqliteStore, type SqliteStore } from "@sigo/sqlite-store";
import {
  COMMENT_TASK_MUTATION,
  CREATE_TASK_MUTATION,
  DELETE_TASK_MUTATION,
  UPDATE_TASK_MUTATION,
  type CreateTaskInput,
  type UpdateTaskInput,
} from "@sigo/tasks/contract";
import { createTasksWorkspaceModule } from "@sigo/tasks/server";
import {
  WORKSPACE_CHANGE_LOG_RETENTION_MS,
  WORKSPACE_SYNC_PROTOCOL,
  WORKSPACES_PATH,
  readWorkspaceSyncRoute,
  workspaceSyncContract,
  workspaceSyncRpcBasePath,
  type Workspace,
  type WorkspaceChangeRecord,
  type WorkspaceRole,
  type WorkspaceSyncEvent,
} from "@sigo/workspaces/contract";
import {
  WorkspaceStoreKernel,
  buildInitialSyncEvents,
  createProjectsWorkspaceModule,
  createWorkspaceDocumentsModule,
  workspaceSyncRouter,
  type WorkspaceSyncRpcContext,
} from "@sigo/workspaces/server";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocketServer, type WebSocket as WsSocket } from "ws";
import { z } from "zod";

import { requestWorkspaceReplica } from "../src/workspace-replica-client.ts";
import { openWorkspaceReplicaStore } from "../src/workspace-replica-store.ts";
import { startWorkspaceReplica } from "../src/workspace-replica.ts";

interface TestMember {
  readonly accountId: string;
  readonly bearer: string;
  role: WorkspaceRole;
  name: string;
}

interface WorkspaceRecord {
  workspace: Workspace;
  store: SqliteStore;
  kernel: WorkspaceStoreKernel;
  readonly members: Map<string, TestMember>;
  readonly sockets: Map<
    WsSocket,
    { readonly accountId: string; readonly push: (event: WorkspaceSyncEvent) => void }
  >;
}

class LocalWorkspaceService {
  readonly workspaces = new Map<string, WorkspaceRecord>();
  readonly tokens = new Map<string, string>();
  readonly catalogRequests: Array<{ accountId: string; status: number }> = [];
  readonly pullRequests: Array<{
    workspaceId: string;
    sinceSeq: number;
    status: number;
    mode?: "delta" | "snapshot";
  }> = [];
  readonly mutateRequests: Array<{ workspaceId: string; mutationId: string; type: string }> = [];
  wsOpenedCount = 0;
  wsClosedCount = 0;
  offline = false;
  nowMs: number;
  private readonly server: Server;
  private readonly wss: WebSocketServer;
  private readonly httpHandler = new FetchRPCHandler(workspaceSyncRouter);
  origin = "";

  constructor(initialNow = 1_700_000_000_000) {
    this.nowMs = initialNow;
    this.wss = new WebSocketServer({
      noServer: true,
      handleProtocols(protocols) {
        return protocols.has(WORKSPACE_SYNC_PROTOCOL) ? WORKSPACE_SYNC_PROTOCOL : false;
      },
    });
    this.server = createServer((req, res) => {
      void this.handleHttp(req, res);
    });
    this.server.on("upgrade", (req, socket, head) => {
      this.handleUpgrade(req, socket, head);
    });
  }

  get openWebSockets(): number {
    let total = 0;
    for (const ws of this.wss.clients) {
      if (ws.readyState === ws.OPEN || ws.readyState === ws.CONNECTING) total++;
    }
    return total;
  }

  async start(): Promise<void> {
    await new Promise<void>((resolve) => {
      this.server.listen(0, "127.0.0.1", () => resolve());
    });
    const address = this.server.address();
    if (!address || typeof address === "string") throw new Error("Failed to bind test server.");
    this.origin = `http://127.0.0.1:${address.port}`;
  }

  async stop(): Promise<void> {
    for (const client of this.wss.clients) client.terminate();
    await new Promise<void>((resolve) => this.wss.close(() => resolve()));
    await new Promise<void>((resolve) => {
      this.server.close(() => resolve());
      this.server.closeAllConnections();
    });
    for (const record of this.workspaces.values()) {
      record.store.close();
    }
  }

  registerToken(bearer: string, accountId: string): void {
    this.tokens.set(bearer, accountId);
  }

  revokeToken(bearer: string): void {
    this.tokens.delete(bearer);
  }

  addWorkspace(input: {
    readonly id: string;
    readonly key: string;
    readonly name: string;
    readonly owner: TestMember;
  }): WorkspaceRecord {
    const store = openNodeSqliteStore(":memory:");
    const workspace: Workspace = {
      id: input.id,
      name: input.name,
      key: input.key,
      color: "tile-1",
      version: 1,
      role: input.owner.role,
      memberCount: 1,
      membersCanInvite: true,
      canInvite: true,
      createdAt: this.nowMs,
      updatedAt: this.nowMs,
    };
    const sockets = new Map<
      WsSocket,
      { readonly accountId: string; readonly push: (event: WorkspaceSyncEvent) => void }
    >();
    const kernel = new WorkspaceStoreKernel({
      store,
      now: () => this.nowMs,
      changeLogRetentionMs: WORKSPACE_CHANGE_LOG_RETENTION_MS,
      modules: [
        createTasksWorkspaceModule(),
        createProjectsWorkspaceModule(),
        createWorkspaceDocumentsModule(),
      ],
      onBroadcastChanges: (changes: readonly WorkspaceChangeRecord[]) => {
        for (const entry of sockets.values()) {
          for (const change of changes) {
            entry.push({ type: "delta", change });
          }
        }
      },
      onBroadcastRosterUpdated: (accountId, event) => {
        for (const entry of sockets.values()) {
          if (entry.accountId === accountId) {
            entry.push({
              type: "roster_updated",
              workspaceKey: event.workspaceKey,
              role: event.role,
            });
          }
        }
      },
      onCloseMemberSockets: (accountId, reason) => {
        for (const [ws, entry] of sockets) {
          if (entry.accountId === accountId) ws.close(4403, reason);
        }
      },
    });
    const record: WorkspaceRecord = {
      workspace,
      store,
      kernel,
      members: new Map([[input.owner.accountId, { ...input.owner }]]),
      sockets,
    };
    this.workspaces.set(input.id, record);
    this.syncRoster(record);
    return record;
  }

  setMember(workspaceId: string, member: TestMember): void {
    const record = this.workspaces.get(workspaceId);
    if (!record) throw new Error(`Missing workspace ${workspaceId}`);
    record.members.set(member.accountId, { ...member });
    this.syncRoster(record);
  }

  removeMember(workspaceId: string, accountId: string): void {
    const record = this.workspaces.get(workspaceId);
    if (!record) throw new Error(`Missing workspace ${workspaceId}`);
    record.members.delete(accountId);
    this.syncRoster(record);
  }

  private syncRoster(record: WorkspaceRecord): void {
    void record.kernel.applyRosterSnapshot({
      workspaceId: record.workspace.id,
      workspaceKey: record.workspace.key,
      rosterVersion: record.kernel.getRosterVersion() + 1,
      deletedAt: null,
      members: [...record.members.values()].map((member) => ({
        accountId: member.accountId,
        role: member.role,
        name: member.name,
        email: `${member.accountId}@example.test`,
      })),
    });
  }

  async createTask(workspaceId: string, accountId: string, payload: CreateTaskInput) {
    const record = this.workspaces.get(workspaceId);
    if (!record) throw new Error(`Missing workspace ${workspaceId}`);
    return record.kernel.executeMutation({
      accountId,
      mutationId: crypto.randomUUID(),
      type: CREATE_TASK_MUTATION,
      payload,
    });
  }

  async updateTask(workspaceId: string, accountId: string, payload: UpdateTaskInput) {
    const record = this.workspaces.get(workspaceId);
    if (!record) throw new Error(`Missing workspace ${workspaceId}`);
    return record.kernel.executeMutation({
      accountId,
      mutationId: crypto.randomUUID(),
      type: UPDATE_TASK_MUTATION,
      payload,
    });
  }

  async deleteTask(workspaceId: string, accountId: string, taskId: string) {
    const record = this.workspaces.get(workspaceId);
    if (!record) throw new Error(`Missing workspace ${workspaceId}`);
    return record.kernel.executeMutation({
      accountId,
      mutationId: crypto.randomUUID(),
      type: DELETE_TASK_MUTATION,
      payload: { id: taskId },
    });
  }

  async commentTask(
    workspaceId: string,
    accountId: string,
    payload: { id: string; taskId: string; body: string },
    mutationId: string = crypto.randomUUID(),
  ) {
    const record = this.workspaces.get(workspaceId);
    if (!record) throw new Error(`Missing workspace ${workspaceId}`);
    return record.kernel.executeMutation({
      accountId,
      mutationId,
      type: COMMENT_TASK_MUTATION,
      payload,
    });
  }

  private authenticateHeader(header: string | undefined): string | undefined {
    if (!header?.startsWith("Bearer ")) return undefined;
    return this.tokens.get(header.slice("Bearer ".length));
  }

  private async handleHttp(
    req: IncomingMessage,
    res: import("node:http").ServerResponse,
  ): Promise<void> {
    if (this.offline) {
      res.destroy();
      return;
    }
    const url = new URL(req.url ?? "/", this.origin);
    const accountId = this.authenticateHeader(req.headers.authorization);

    if (url.pathname === "/api/auth/get-session" && req.method === "GET") {
      if (!accountId) {
        res
          .writeHead(401, { "Content-Type": "application/json" })
          .end(JSON.stringify({ error: "unauthorized" }));
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" }).end(
        JSON.stringify({
          user: { id: accountId, name: "Token User", email: `${accountId}@example.test` },
          session: { expiresAt: new Date(this.nowMs + 3_600_000).toISOString() },
        }),
      );
      return;
    }

    if (url.pathname === WORKSPACES_PATH && req.method === "GET") {
      if (!accountId) {
        this.catalogRequests.push({ accountId: "", status: 401 });
        res
          .writeHead(401, { "Content-Type": "application/json" })
          .end(JSON.stringify({ error: "unauthorized" }));
        return;
      }
      const list: Workspace[] = [];
      for (const record of this.workspaces.values()) {
        const member = record.members.get(accountId);
        if (!member) continue;
        list.push({
          ...record.workspace,
          role: member.role,
          canInvite:
            member.role === "owner" ||
            (member.role === "member" && record.workspace.membersCanInvite),
        });
      }
      this.catalogRequests.push({ accountId, status: 200 });
      res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(list));
      return;
    }

    const route = readWorkspaceSyncRoute(url.pathname);
    if (route?.mode === "rpc") {
      const record = this.workspaces.get(route.workspaceId);
      const chunks: Buffer[] = [];
      for await (const chunk of req) if (Buffer.isBuffer(chunk)) chunks.push(chunk);
      const bodyBuffer = Buffer.concat(chunks);
      const bodyText = bodyBuffer.toString("utf8");

      let pullEntry:
        | { workspaceId: string; sinceSeq: number; status: number; mode?: "delta" | "snapshot" }
        | undefined;
      if (url.pathname.endsWith("/pull")) {
        const parsed = z
          .object({ json: z.object({ sinceSeq: z.number().int() }).optional() })
          .safeParse(JSON.parse(bodyText));
        if (parsed.success) {
          const sinceSeq = parsed.data.json?.sinceSeq ?? -1;
          const status = !accountId ? 401 : !record || !record.members.has(accountId) ? 404 : 200;
          pullEntry = { workspaceId: route.workspaceId, sinceSeq, status };
          this.pullRequests.push(pullEntry);
        }
      } else if (url.pathname.endsWith("/mutate")) {
        const parsed = z
          .object({
            json: z.object({ mutationId: z.string(), type: z.string() }).optional(),
          })
          .safeParse(JSON.parse(bodyText));
        if (parsed.success && parsed.data.json) {
          this.mutateRequests.push({
            workspaceId: route.workspaceId,
            mutationId: parsed.data.json.mutationId,
            type: parsed.data.json.type,
          });
        }
      }

      if (!accountId) {
        res.writeHead(401, { "Content-Type": "application/json" }).end(
          JSON.stringify({
            json: {
              defined: true,
              code: "UNAUTHORIZED",
              status: 401,
              message: "session_required",
            },
          }),
        );
        return;
      }
      if (!record || !record.members.has(accountId)) {
        res.writeHead(404, { "Content-Type": "application/json" }).end(
          JSON.stringify({
            json: {
              defined: true,
              code: "NOT_FOUND",
              status: 404,
              message: "Workspace not found.",
            },
          }),
        );
        return;
      }

      const fetchRequest = new Request(url, {
        method: req.method ?? "POST",
        headers: {
          "Content-Type": req.headers["content-type"] ?? "application/json",
          Authorization: req.headers.authorization ?? "",
        },
        body: bodyBuffer,
      });
      const result = await this.httpHandler.handle(fetchRequest, {
        prefix: workspaceSyncRpcBasePath(route.workspaceId),
        context: { kernel: record.kernel, accountId } satisfies WorkspaceSyncRpcContext,
      });
      if (!result.matched) {
        res.writeHead(404).end();
        return;
      }
      const responseBytes = Buffer.from(await result.response.arrayBuffer());
      if (pullEntry && result.response.status === 200) {
        const parsed = z
          .object({ json: z.object({ mode: z.enum(["delta", "snapshot"]) }).optional() })
          .safeParse(JSON.parse(responseBytes.toString("utf8")));
        if (parsed.success && parsed.data.json) pullEntry.mode = parsed.data.json.mode;
      }
      res.writeHead(result.response.status, Object.fromEntries(result.response.headers.entries()));
      res.end(responseBytes);
      return;
    }

    res.writeHead(404).end();
  }

  private handleUpgrade(
    req: IncomingMessage,
    socket: import("node:stream").Duplex,
    head: Buffer,
  ): void {
    if (this.offline) {
      socket.destroy();
      return;
    }
    const url = new URL(req.url ?? "/", this.origin);
    const route = readWorkspaceSyncRoute(url.pathname);
    if (route?.mode !== "ws") {
      socket.destroy();
      return;
    }
    const protocols = (req.headers["sec-websocket-protocol"] ?? "")
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean);
    const bearer = protocols[1];
    const accountId = bearer ? this.tokens.get(bearer) : undefined;
    const record = this.workspaces.get(route.workspaceId);
    if (!accountId || !record || !record.members.has(accountId)) {
      socket.write("HTTP/1.1 404 Not Found\r\n\r\n");
      socket.destroy();
      return;
    }
    this.wss.handleUpgrade(req, socket, head, (ws) => {
      this.wsOpenedCount++;
      const queue: WorkspaceSyncEvent[] = [];
      let wake: (() => void) | undefined;
      let closed = false;
      const push = (event: WorkspaceSyncEvent) => {
        if (closed) return;
        queue.push(event);
        wake?.();
        wake = undefined;
      };
      record.sockets.set(ws, { accountId, push });
      ws.once("close", () => {
        closed = true;
        this.wsClosedCount++;
        record.sockets.delete(ws);
        wake?.();
        wake = undefined;
      });

      const isClosed = () => closed;
      const liveOs = implement(workspaceSyncContract).$context<WorkspaceSyncRpcContext>();
      const liveRouter = liveOs.router({
        ...workspaceSyncRouter,
        sync: liveOs.sync.handler(async ({ input, context, errors }) => {
          if (!context.accountId) throw errors.UNAUTHORIZED();
          const initial = await context.kernel.pull({
            accountId: context.accountId,
            sinceSeq: input.sinceSeq,
          });
          const initialEvents = buildInitialSyncEvents(initial);
          return (async function* streamLive() {
            for (const event of initialEvents) yield event;
            while (!isClosed()) {
              while (queue.length > 0) {
                const next = queue.shift();
                if (next) yield next;
              }
              if (isClosed()) break;
              await new Promise<void>((resolve) => {
                wake = resolve;
              });
            }
          })();
        }),
      });
      const wsHandler = new WsRPCHandler(liveRouter);
      void wsHandler.upgrade(ws, { context: { kernel: record.kernel, accountId } });
    });
  }
}

function writeTestAccountLink(directory: string, service: string, accountId: string): void {
  const db = openNodeSqliteStore(join(directory, "environment.sqlite"));
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS account_link (
        singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
        service TEXT NOT NULL,
        account_id TEXT NOT NULL,
        linked_at INTEGER NOT NULL,
        unlinked_at INTEGER,
        account_name TEXT
      );
    `);
    db.run(
      `INSERT INTO account_link (singleton, service, account_id, linked_at, unlinked_at, account_name)
       VALUES (1, ?, ?, ?, NULL, NULL)
       ON CONFLICT (singleton) DO UPDATE SET
         service = excluded.service,
         account_id = excluded.account_id,
         linked_at = max(account_link.linked_at + 1, excluded.linked_at),
         unlinked_at = NULL`,
      service,
      accountId,
      Date.now(),
    );
  } finally {
    db.close();
  }
}

async function waitFor(check: () => boolean, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  expect(check()).toBe(true);
}

describe("Workspace replica on-demand sync and durable outbox", () => {
  const roots: string[] = [];
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length) {
      await cleanups.pop()?.();
    }
    while (roots.length) {
      const root = roots.pop();
      if (root) rmSync(root, { recursive: true, force: true });
    }
  });

  function createRoot() {
    const root = mkdtempSync(join(tmpdir(), "sigo-replica-ondemand-"));
    roots.push(root);
    return root;
  }

  it("starts idle without opening live subscriptions when outbox is empty, and closes live subscriptions once idle", async () => {
    const root = createRoot();
    const service = new LocalWorkspaceService();
    await service.start();
    cleanups.push(() => service.stop());

    const owner: TestMember = {
      accountId: "acc_owner",
      bearer: "sigo_pat_owner",
      role: "owner",
      name: "Owner",
    };
    service.registerToken(owner.bearer, owner.accountId);
    const workspaceId = crypto.randomUUID();
    const record = service.addWorkspace({
      id: workspaceId,
      key: "PAY",
      name: "Payments",
      owner,
    });
    await service.createTask(workspaceId, owner.accountId, {
      id: "task-seed",
      title: "Seed Task",
    });

    // Seed cached catalog + checkpoint as if a previous daemon session already synced this scope.
    const preStore = openWorkspaceReplicaStore(root);
    const scope = { service: service.origin, accountId: owner.accountId, receiptId: "rcpt_1" };
    preStore.saveCatalog(scope, [record.workspace]);
    preStore.close();

    // Start replica with empty outbox and short idle timeout.
    const replica = await startWorkspaceReplica(root, {
      idleTimeoutMs: 80,
      readCredential: async () => ({
        bearer: owner.bearer,
        accountId: owner.accountId,
        receiptId: "rcpt_1",
      }),
    });
    cleanups.push(() => replica.stop());

    // Wait briefly to confirm boot does NOT eagerly poll catalog or open live WebSockets.
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(service.catalogRequests).toHaveLength(0);
    expect(service.wsOpenedCount).toBe(0);
    expect(service.openWebSockets).toBe(0);

    // Consumer read triggers on-demand catch-up and opens live subscription.
    const catalog = await requestWorkspaceReplica(root, {
      action: "catalog",
      service: service.origin,
    });
    expect(catalog.type).toBe("catalog");
    const tasks = await requestWorkspaceReplica(root, {
      action: "task_list",
      service: service.origin,
      id: workspaceId,
      filters: {},
    });
    expect(tasks).toMatchObject({
      type: "task_list",
      tasks: [{ id: "task-seed", title: "Seed Task" }],
    });
    await waitFor(() => service.wsOpenedCount >= 1);

    // Once consumer stops reading and outbox is empty, live subscriptions close cleanly.
    await waitFor(
      () =>
        service.openWebSockets === 0 &&
        service.wsClosedCount >= 1 &&
        replica.state().liveScopes === 0 &&
        replica.state().liveStreams === 0 &&
        replica.state().activeScopes === 0,
    );
  });

  it("catches up from the saved cursor via deltas when online, and refreshes from a snapshot when the cursor expires", async () => {
    const root = createRoot();
    const service = new LocalWorkspaceService();
    await service.start();
    cleanups.push(() => service.stop());

    const owner: TestMember = {
      accountId: "acc_owner",
      bearer: "sigo_pat_owner",
      role: "owner",
      name: "Owner",
    };
    service.registerToken(owner.bearer, owner.accountId);
    const workspaceId = crypto.randomUUID();
    service.addWorkspace({ id: workspaceId, key: "PAY", name: "Payments", owner });
    await service.createTask(workspaceId, owner.accountId, {
      id: "task-1",
      title: "Initial Title",
    });

    const replica = await startWorkspaceReplica(root, {
      idleTimeoutMs: 70,
      readCredential: async () => ({
        bearer: owner.bearer,
        accountId: owner.accountId,
        receiptId: "rcpt_1",
      }),
    });
    cleanups.push(() => replica.stop());

    // Initial online read populates catalog and snapshot.
    expect(
      (await requestWorkspaceReplica(root, { action: "catalog", service: service.origin })).type,
    ).toBe("catalog");
    expect(
      await requestWorkspaceReplica(root, {
        action: "task_view",
        service: service.origin,
        id: workspaceId,
        taskId: "task-1",
      }),
    ).toMatchObject({ type: "task_view", task: { title: "Initial Title" } });

    // Wait for live subscriptions to close completely.
    await waitFor(() => service.openWebSockets === 0 && replica.state().activeScopes === 0);

    // Server changes while subscriptions are paused (within retention window).
    await service.updateTask(workspaceId, owner.accountId, {
      id: "task-1",
      title: "Updated While Paused",
    });
    await service.createTask(workspaceId, owner.accountId, {
      id: "task-2",
      title: "Added While Paused",
    });

    const pullsBeforeDelta = service.pullRequests.length;
    const afterDelta = await requestWorkspaceReplica(root, {
      action: "task_list",
      service: service.origin,
      id: workspaceId,
      filters: {},
    });
    expect(afterDelta).toMatchObject({
      type: "task_list",
      tasks: expect.arrayContaining([
        expect.objectContaining({ id: "task-1", title: "Updated While Paused" }),
        expect.objectContaining({ id: "task-2", title: "Added While Paused" }),
      ]),
    });
    const deltaPull = service.pullRequests.at(pullsBeforeDelta);
    expect(deltaPull?.sinceSeq).toBeGreaterThan(0);
    expect(deltaPull?.mode).toBe("delta");

    // Wait for idle teardown again.
    await waitFor(() => service.openWebSockets === 0 && replica.state().activeScopes === 0);

    // Mutate while paused, then advance server clock beyond the 30-day retention window so the
    // missed change ages out and the saved cursor is genuinely outside the retained window.
    await service.deleteTask(workspaceId, owner.accountId, "task-2");
    service.nowMs += WORKSPACE_CHANGE_LOG_RETENTION_MS + 60_000;
    await service.updateTask(workspaceId, owner.accountId, {
      id: "task-1",
      title: "Post-Retention Snapshot Title",
    });

    const pullsBeforeSnapshot = service.pullRequests.length;
    const afterRetention = await requestWorkspaceReplica(root, {
      action: "task_list",
      service: service.origin,
      id: workspaceId,
      filters: {},
    });
    expect(afterRetention).toMatchObject({
      type: "task_list",
      tasks: [expect.objectContaining({ id: "task-1", title: "Post-Retention Snapshot Title" })],
    });
    const snapshotPull = service.pullRequests.at(pullsBeforeSnapshot);
    expect(snapshotPull?.sinceSeq).toBeGreaterThan(0);
    expect(snapshotPull?.mode).toBe("snapshot");

    // Returns to subscription-free idle state again.
    await waitFor(() => service.openWebSockets === 0 && replica.state().activeScopes === 0);
  });

  it("enforces membership revocation, role downgrade, and session revocation on next online read after pause", async () => {
    const root = createRoot();
    const service = new LocalWorkspaceService();
    await service.start();
    cleanups.push(() => service.stop());

    const owner: TestMember = {
      accountId: "acc_owner",
      bearer: "sigo_pat_owner",
      role: "owner",
      name: "Owner",
    };
    const member: TestMember = {
      accountId: "acc_member",
      bearer: "sigo_pat_member",
      role: "member",
      name: "Member",
    };
    service.registerToken(owner.bearer, owner.accountId);
    service.registerToken(member.bearer, member.accountId);

    const payId = crypto.randomUUID();
    const opsId = crypto.randomUUID();
    service.addWorkspace({ id: payId, key: "PAY", name: "Payments", owner });
    service.addWorkspace({ id: opsId, key: "OPS", name: "Operations", owner });
    service.setMember(payId, member);
    service.setMember(opsId, member);
    await service.createTask(payId, owner.accountId, { id: "pay-1", title: "Pay Task" });
    await service.createTask(opsId, owner.accountId, { id: "ops-1", title: "Ops Task" });

    const replica = await startWorkspaceReplica(root, {
      idleTimeoutMs: 70,
      readCredential: async () => ({
        bearer: member.bearer,
        accountId: member.accountId,
        receiptId: "rcpt_member",
      }),
    });
    cleanups.push(() => replica.stop());

    // Initial reads cache both PAY and OPS as member.
    expect(
      (await requestWorkspaceReplica(root, { action: "catalog", service: service.origin })).type,
    ).toBe("catalog");
    expect(
      (
        await requestWorkspaceReplica(root, {
          action: "task_list",
          service: service.origin,
          id: payId,
          filters: {},
        })
      ).type,
    ).toBe("task_list");
    expect(
      (
        await requestWorkspaceReplica(root, {
          action: "task_list",
          service: service.origin,
          id: opsId,
          filters: {},
        })
      ).type,
    ).toBe("task_list");

    // Wait for live subscriptions to pause completely.
    await waitFor(() => service.openWebSockets === 0 && replica.state().activeScopes === 0);

    // While paused: revoke member from OPS and downgrade member -> guest in PAY.
    service.removeMember(opsId, member.accountId);
    service.setMember(payId, { ...member, role: "guest" });

    // Direct content read on OPS immediately enforces revocation without calling catalog first.
    const revokedRead = await requestWorkspaceReplica(root, {
      action: "task_list",
      service: service.origin,
      id: opsId,
      filters: {},
    });
    expect(revokedRead).toMatchObject({
      type: "error",
      code: "usage",
      message: "That Workspace is unavailable in the replica.",
    });

    // Next online read on PAY updates cached role to guest, and writes are refused.
    const downgradedRead = await requestWorkspaceReplica(root, {
      action: "task_list",
      service: service.origin,
      id: payId,
      filters: {},
    });
    expect(downgradedRead).toMatchObject({
      type: "task_list",
      workspace: { id: payId, role: "guest" },
    });
    const refusedWrite = await requestWorkspaceReplica(root, {
      action: "mutate",
      service: service.origin,
      id: payId,
      wait: false,
      mutation: {
        mutationId: crypto.randomUUID(),
        type: CREATE_TASK_MUTATION,
        payload: { id: crypto.randomUUID(), title: "Should be refused" },
      },
    });
    expect(refusedWrite).toMatchObject({
      type: "error",
      code: "usage",
      message: "Guests can only view this Workspace.",
    });

    // Wait for idle teardown again, then revoke bearer token (401) while paused.
    await waitFor(() => service.openWebSockets === 0 && replica.state().activeScopes === 0);
    service.revokeToken(member.bearer);

    const unauthorized = await requestWorkspaceReplica(root, {
      action: "task_list",
      service: service.origin,
      id: payId,
      filters: {},
    });
    expect(unauthorized).toMatchObject({ type: "error", code: "sign_in_required" });

    // Scope was purged and receipt revoked in SQLite on 401.
    service.offline = true;
    const afterPurge = await requestWorkspaceReplica(root, {
      action: "catalog",
      service: service.origin,
    });
    expect(afterPurge).toMatchObject({ type: "error", code: "sign_in_required" });
  });

  it("preserves offline authorization semantics (cached read, guest refusal, revoked receipt, account link mismatch, PAT)", async () => {
    const root = createRoot();
    const service = new LocalWorkspaceService();
    await service.start();
    cleanups.push(() => service.stop());

    const owner: TestMember = {
      accountId: "acc_owner",
      bearer: "sigo_pat_owner",
      role: "owner",
      name: "Owner",
    };
    const guest: TestMember = {
      accountId: "acc_guest",
      bearer: generatePersonalAccessToken(),
      role: "guest",
      name: "Guest",
    };
    service.registerToken(owner.bearer, owner.accountId);
    service.registerToken(guest.bearer, guest.accountId);

    const workspaceId = crypto.randomUUID();
    service.addWorkspace({ id: workspaceId, key: "PAY", name: "Payments", owner });
    service.setMember(workspaceId, guest);
    await service.createTask(workspaceId, owner.accountId, { id: "pay-1", title: "Offline Safe" });

    let receiptId = "rcpt_owner";
    const replica = await startWorkspaceReplica(root, {
      idleTimeoutMs: 70,
      serviceDeadlineMs: 300,
      readCredential: async () => ({
        bearer: owner.bearer,
        accountId: owner.accountId,
        receiptId,
      }),
    });
    cleanups.push(() => replica.stop());

    // Sync both saved credential (owner) and explicit PAT (guest) while online.
    expect(
      (await requestWorkspaceReplica(root, { action: "catalog", service: service.origin })).type,
    ).toBe("catalog");
    const onlineOwnerView = await requestWorkspaceReplica(root, {
      action: "task_view",
      service: service.origin,
      id: workspaceId,
      taskId: "pay-1",
    });
    expect(onlineOwnerView.type).toBe("task_view");

    expect(
      (
        await requestWorkspaceReplica(root, {
          action: "catalog",
          service: service.origin,
          token: guest.bearer,
        })
      ).type,
    ).toBe("catalog");
    expect(
      (
        await requestWorkspaceReplica(root, {
          action: "task_view",
          service: service.origin,
          token: guest.bearer,
          id: workspaceId,
          taskId: "pay-1",
        })
      ).type,
    ).toBe("task_view");

    // Wait for live subscriptions to close completely, then go offline.
    await waitFor(() => service.openWebSockets === 0 && replica.state().activeScopes === 0);
    const wentOfflineAt = Date.now();
    service.offline = true;

    // 1. Saved credential offline read succeeds without mutating syncedAt.
    const offlineOwnerView = await requestWorkspaceReplica(root, {
      action: "task_view",
      service: service.origin,
      id: workspaceId,
      taskId: "pay-1",
    });
    expect(offlineOwnerView).toMatchObject({
      type: "task_view",
      task: { id: "pay-1", title: "Offline Safe" },
    });
    const offlineSyncedAt =
      offlineOwnerView.type === "task_view" ? offlineOwnerView.cache.syncedAt : -1;
    expect(offlineSyncedAt).toBeGreaterThan(0);
    expect(offlineSyncedAt).toBeLessThanOrEqual(wentOfflineAt);
    await new Promise((resolve) => setTimeout(resolve, 15));
    const offlineOwnerViewAgain = await requestWorkspaceReplica(root, {
      action: "task_view",
      service: service.origin,
      id: workspaceId,
      taskId: "pay-1",
    });
    expect(offlineOwnerViewAgain).toMatchObject({
      type: "task_view",
      cache: { syncedAt: offlineSyncedAt },
    });

    // 2. Previously validated PAT still reads offline after idle teardown, and guest write is refused offline.
    const offlineGuestView = await requestWorkspaceReplica(root, {
      action: "task_view",
      service: service.origin,
      token: guest.bearer,
      id: workspaceId,
      taskId: "pay-1",
    });
    expect(offlineGuestView).toMatchObject({
      type: "task_view",
      workspace: { role: "guest" },
      task: { id: "pay-1", title: "Offline Safe" },
    });
    const offlineGuestWrite = await requestWorkspaceReplica(root, {
      action: "mutate",
      service: service.origin,
      token: guest.bearer,
      id: workspaceId,
      wait: false,
      mutation: {
        mutationId: crypto.randomUUID(),
        type: CREATE_TASK_MUTATION,
        payload: { id: crypto.randomUUID(), title: "Guest offline write" },
      },
    });
    expect(offlineGuestWrite).toMatchObject({
      type: "error",
      code: "usage",
      message: "Guests can only view this Workspace.",
    });

    // 3. Account link mismatch refuses offline access.
    writeTestAccountLink(root, service.origin, "acc_different");
    const mismatched = await requestWorkspaceReplica(root, {
      action: "task_view",
      service: service.origin,
      id: workspaceId,
      taskId: "pay-1",
    });
    expect(mismatched).toMatchObject({ type: "error", code: "account_mismatch" });

    // Restore matching link and verify revoked receipt blocks offline access.
    writeTestAccountLink(root, service.origin, owner.accountId);
    expect(
      await requestWorkspaceReplica(root, {
        action: "forget",
        service: service.origin,
        accountId: owner.accountId,
        receiptId,
      }),
    ).toEqual({ type: "ok" });
    const afterRevokedReceipt = await requestWorkspaceReplica(root, {
      action: "catalog",
      service: service.origin,
    });
    expect(afterRevokedReceipt).toMatchObject({ type: "error", code: "sign_in_required" });
  });

  it("delivers pending outbox writes without live subscriptions across restart with original mutationId, then returns to idle", async () => {
    const root = createRoot();
    const service = new LocalWorkspaceService();
    await service.start();
    cleanups.push(() => service.stop());

    const owner: TestMember = {
      accountId: "acc_owner",
      bearer: "sigo_pat_owner",
      role: "owner",
      name: "Owner",
    };
    service.registerToken(owner.bearer, owner.accountId);
    const workspaceId = crypto.randomUUID();
    const record = service.addWorkspace({ id: workspaceId, key: "PAY", name: "Payments", owner });
    await service.createTask(workspaceId, owner.accountId, { id: "pay-1", title: "Seed Task" });

    const readCredential = async () => ({
      bearer: owner.bearer,
      accountId: owner.accountId,
      receiptId: "rcpt_owner",
    });

    let replica = await startWorkspaceReplica(root, {
      idleTimeoutMs: 70,
      serviceDeadlineMs: 300,
      readCredential,
    });
    const stopActive = async () => {
      await replica.stop();
    };
    cleanups.push(stopActive);

    // Sync initial state, then let live subscriptions close cleanly.
    expect(
      (await requestWorkspaceReplica(root, { action: "catalog", service: service.origin })).type,
    ).toBe("catalog");
    expect(
      (
        await requestWorkspaceReplica(root, {
          action: "task_list",
          service: service.origin,
          id: workspaceId,
          filters: {},
        })
      ).type,
    ).toBe("task_list");
    await waitFor(() => service.openWebSockets === 0 && replica.state().activeScopes === 0);

    // Go offline and enqueue two mutations while Workbench/subscriptions are closed.
    service.offline = true;
    const replayMutationId = crypto.randomUUID();
    const replayCommentId = crypto.randomUUID();
    const secondMutationId = crypto.randomUUID();
    const secondCommentId = crypto.randomUUID();

    const queued1 = await requestWorkspaceReplica(root, {
      action: "mutate",
      service: service.origin,
      id: workspaceId,
      wait: false,
      mutation: {
        mutationId: replayMutationId,
        type: COMMENT_TASK_MUTATION,
        payload: { id: replayCommentId, taskId: "pay-1", body: "First queued comment" },
      },
    });
    expect(queued1).toEqual({ type: "mutation", mutationId: replayMutationId, queued: true });

    const queued2 = await requestWorkspaceReplica(root, {
      action: "mutate",
      service: service.origin,
      id: workspaceId,
      wait: false,
      mutation: {
        mutationId: secondMutationId,
        type: COMMENT_TASK_MUTATION,
        payload: { id: secondCommentId, taskId: "pay-1", body: "Second queued comment" },
      },
    });
    expect(queued2).toEqual({ type: "mutation", mutationId: secondMutationId, queued: true });

    // Confirm outbox is running while live subscriptions remain closed.
    expect(replica.state().liveScopes).toBe(0);
    expect(replica.state().liveStreams).toBe(0);
    expect(replica.state().activeOutboxes).toBe(1);

    // Simulate Host daemon / Replica restart while mutations are still pending.
    await replica.stop();
    const wsOpenedBeforeRestart = service.wsOpenedCount;

    // Simulate lost-ack case: server already applied mutation 1 with the exact same mutationId.
    await service.commentTask(
      workspaceId,
      owner.accountId,
      { id: replayCommentId, taskId: "pay-1", body: "First queued comment" },
      replayMutationId,
    );

    // Restart replica while Service is still offline: boot starts outbox-only without any consumer call!
    replica = await startWorkspaceReplica(root, {
      idleTimeoutMs: 70,
      serviceDeadlineMs: 300,
      readCredential,
    });
    await waitFor(() => replica.state().activeOutboxes === 1);
    expect(replica.state().liveScopes).toBe(0);
    expect(replica.state().liveStreams).toBe(0);
    expect(service.wsOpenedCount).toBe(wsOpenedBeforeRestart);

    // Bring Service back online with NO local consumers or Workbenches open!
    service.offline = false;

    // Wait for outbox to drain and return cleanly to zero-subscription idle state.
    await waitFor(
      () =>
        replica.state().activeOutboxes === 0 &&
        replica.state().liveScopes === 0 &&
        replica.state().liveStreams === 0 &&
        replica.state().activeScopes === 0,
      5000,
    );
    expect(service.wsOpenedCount).toBe(wsOpenedBeforeRestart);
    expect(service.openWebSockets).toBe(0);

    // Verify original mutation IDs were sent and server applied each comment exactly once.
    const sentIds = service.mutateRequests.map((entry) => entry.mutationId);
    expect(sentIds).toContain(replayMutationId);
    expect(sentIds).toContain(secondMutationId);

    const pulled = await record.kernel.pull({ accountId: owner.accountId, sinceSeq: 0 });
    expect(pulled.mode).toBe("snapshot");
    const comments =
      pulled.mode === "snapshot"
        ? (pulled.collections.find((col) => col.collection === "task_comments")?.items ?? [])
        : [];
    expect(comments).toHaveLength(2);
    expect(comments).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: replayCommentId, body: "First queued comment" }),
        expect.objectContaining({ id: secondCommentId, body: "Second queued comment" }),
      ]),
    );
  });
});
