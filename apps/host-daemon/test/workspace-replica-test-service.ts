// Fake local Workspace Service (HTTP catalog, pull, mutate, and live sync WebSocket) for replica tests.
import { createServer, type IncomingMessage, type Server } from "node:http";
import { join } from "node:path";

import { implement } from "@orpc/server";
import { RPCHandler as FetchRPCHandler } from "@orpc/server/fetch";
import { RPCHandler as WsRPCHandler } from "@orpc/server/ws";
import { createWorkspaceDocumentsModule } from "@sigo/documents/server";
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
  workspaceSyncRpcBasePath,
  workspaceSyncContract,
  type Workspace,
  type WorkspaceChangeRecord,
  type WorkspaceMutateOutput,
  type WorkspaceRole,
  type WorkspaceSyncEvent,
} from "@sigo/workspaces/contract";
import {
  WorkspaceStoreKernel,
  buildInitialSyncEvents,
  createProjectsWorkspaceModule,
  workspaceSyncRouter,
  type WorkspaceSyncRpcContext,
} from "@sigo/workspaces/server";
import { expect } from "vitest";
import { WebSocketServer, type WebSocket as WsSocket } from "ws";
import { z } from "zod";

export interface TestMember {
  readonly accountId: string;
  readonly bearer: string;
  role: WorkspaceRole;
  name: string;
}

export interface WorkspaceRecord {
  workspace: Workspace;
  store: SqliteStore;
  kernel: WorkspaceStoreKernel;
  readonly members: Map<string, TestMember>;
  readonly sockets: Map<
    WsSocket,
    { readonly accountId: string; readonly push: (event: WorkspaceSyncEvent) => void }
  >;
}

export class LocalWorkspaceService {
  readonly workspaces: Map<string, WorkspaceRecord> = new Map();
  readonly tokens: Map<string, string> = new Map();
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

  async createTask(
    workspaceId: string,
    accountId: string,
    payload: CreateTaskInput,
  ): Promise<WorkspaceMutateOutput> {
    const record = this.workspaces.get(workspaceId);
    if (!record) throw new Error(`Missing workspace ${workspaceId}`);
    return record.kernel.executeMutation({
      accountId,
      mutationId: crypto.randomUUID(),
      type: CREATE_TASK_MUTATION,
      payload,
    });
  }

  async updateTask(
    workspaceId: string,
    accountId: string,
    payload: UpdateTaskInput,
  ): Promise<WorkspaceMutateOutput> {
    const record = this.workspaces.get(workspaceId);
    if (!record) throw new Error(`Missing workspace ${workspaceId}`);
    return record.kernel.executeMutation({
      accountId,
      mutationId: crypto.randomUUID(),
      type: UPDATE_TASK_MUTATION,
      payload,
    });
  }

  async deleteTask(
    workspaceId: string,
    accountId: string,
    taskId: string,
  ): Promise<WorkspaceMutateOutput> {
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
  ): Promise<WorkspaceMutateOutput> {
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

export function writeTestAccountLink(directory: string, service: string, accountId: string): void {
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

export async function waitFor(check: () => boolean, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  expect(check()).toBe(true);
}
