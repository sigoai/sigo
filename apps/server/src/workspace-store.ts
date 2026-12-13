import { RPCHandler as FetchRPCHandler } from "@orpc/server/fetch";
import { encodeHibernationRPCEvent, HibernationPlugin } from "@orpc/server/hibernation";
import { RPCHandler as WebSocketRPCHandler } from "@orpc/server/websocket";
import { readAccountProfiles } from "@sigo/accounts/server";
import type { CollabAdmissionResult } from "@sigo/collab/room";
import type { CollabRevisionDetail, CollabRevisionSummary } from "@sigo/collab/schema";
import type { CollabRevisionStore } from "@sigo/collab/server";
import { openDurableObjectSqliteStore, type DurableObjectSqliteStorage } from "@sigo/sqlite-store";
import { createTasksWorkspaceModule } from "@sigo/tasks/server";
import {
  WORKSPACE_SYNC_PROTOCOL,
  workspaceRoleSchema,
  workspaceSyncRpcBasePath,
  type WorkspaceRole,
} from "@sigo/workspaces/contract";
import {
  buildInitialSyncEvents,
  createWorkspaceDocumentsModule,
  readWorkspaceRosterSnapshot,
  WorkspaceStoreKernel,
  WorkspaceStoreError,
  workspaceSyncRouter,
  type WorkspaceAlarmScheduler,
  createProjectsWorkspaceModule,
  type WorkspaceContentModule,
  type WorkspaceRoomRecord,
  type WorkspaceRosterSnapshot,
  type WorkspaceStorePort,
} from "@sigo/workspaces/server";
import { DurableObject } from "cloudflare:workers";
import { z } from "zod";

import type { CollabRoom } from "./collab-room.ts";
import {
  createCollabRevisionStore,
  createCollabRoomsWorkspaceModule,
} from "./collab-rooms-module.ts";
import { openDatabase } from "./database.ts";

// Per-Workspace SQLite-backed Durable Object (ADR-0059).
// Lives in `sigo-server` (never `sigo-relay`). Single writer, change log (`seq`), `mutationId` idempotency store,
// member roster mirror, and hibernating WebSocket broadcast hub for one Workspace.

export const WORKSPACE_STORE_HEADER_WORKSPACE_ID = "x-sigo-workspace-id";
export const WORKSPACE_STORE_HEADER_ACCOUNT_ID = "x-sigo-account-id";
export const WORKSPACE_STORE_HEADER_ROSTER_VERSION = "x-sigo-roster-version";

export interface WorkspaceStoreBindings {
  DB: D1Database;
  CLOUD_STORAGE?: R2Bucket;
  COLLAB_ROOM?: DurableObjectNamespace<CollabRoom>;
}

const socketAttachmentSchema = z.object({
  socketId: z.string().min(1),
  workspaceId: z.string().min(1),
  accountId: z.string().min(1),
  role: workspaceRoleSchema,
  syncStreamId: z.string().nullable(),
});
type SocketAttachment = z.infer<typeof socketAttachmentSchema>;

function adaptStorage(storage: DurableObjectStorage): DurableObjectSqliteStorage {
  return {
    sql: {
      exec(query, ...bindings) {
        return storage.sql.exec(query, ...bindings);
      },
    },
    transactionSync<T>(closure: () => T): T {
      return storage.transactionSync(closure);
    },
  };
}

function createAlarmScheduler(storage: DurableObjectStorage): WorkspaceAlarmScheduler {
  return {
    async setAlarm(atMs: number): Promise<void> {
      await storage.setAlarm(atMs);
    },
    async deleteAlarm(): Promise<void> {
      await storage.deleteAlarm();
    },
    async getAlarm(): Promise<number | null> {
      return (await storage.getAlarm()) ?? null;
    },
  };
}

function parseAttachment(ws: WebSocket): SocketAttachment | null {
  const raw: unknown = ws.deserializeAttachment();
  const parsed = socketAttachmentSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

function hasProtocol(request: Request, protocol: string): boolean {
  const header = request.headers.get("Sec-WebSocket-Protocol");
  if (!header) return false;
  return header
    .split(",")
    .map((entry) => entry.trim())
    .includes(protocol);
}

/**
 * Default content modules registered in `WorkspaceStore`.
 * Stage 2 modules (`CollabRoom` hooks in SIGO-651, full Tasks in SIGO-652) plug into this list
 * through `WorkspaceContentModule` without calling one another directly.
 */
function defaultWorkspaceContentModules(
  env: WorkspaceStoreBindings,
): readonly WorkspaceContentModule[] {
  return [
    createTasksWorkspaceModule(),
    createWorkspaceDocumentsModule(),
    createProjectsWorkspaceModule(),
    ...(env.COLLAB_ROOM
      ? [
          createCollabRoomsWorkspaceModule({
            collabRooms: env.COLLAB_ROOM,
            cloudStorage: env.CLOUD_STORAGE,
          }),
        ]
      : []),
  ];
}

export class WorkspaceStore extends DurableObject<WorkspaceStoreBindings> {
  private readonly kernel: WorkspaceStoreKernel;
  private readonly revisions: CollabRevisionStore;
  private readonly wsRpcHandler: WebSocketRPCHandler<{
    readonly kernel: WorkspaceStoreKernel;
    readonly accountId: string | undefined;
    readonly socketId?: string | undefined;
    readonly onSyncStreamOpened?:
      | ((streamId: string, initial: Parameters<typeof buildInitialSyncEvents>[0]) => void)
      | undefined;
  }>;
  private readonly httpRpcHandler: FetchRPCHandler<{
    readonly kernel: WorkspaceStoreKernel;
    readonly accountId: string | undefined;
  }>;
  private migratedInInstance = false;
  private syncedD1InInstance = false;

  protected contentModules(env: WorkspaceStoreBindings): readonly WorkspaceContentModule[] {
    return defaultWorkspaceContentModules(env);
  }

  protected now(): number {
    return Date.now();
  }

  constructor(ctx: DurableObjectState, env: WorkspaceStoreBindings) {
    super(ctx, env);
    const store = openDurableObjectSqliteStore(adaptStorage(ctx.storage));
    this.revisions = createCollabRevisionStore(store, env.CLOUD_STORAGE);
    this.kernel = new WorkspaceStoreKernel({
      store,
      modules: this.contentModules(env),
      now: () => this.now(),
      alarmScheduler: createAlarmScheduler(ctx.storage),
      onBroadcastChanges: (changes, excludeSocketId) => {
        for (const ws of this.ctx.getWebSockets()) {
          const attachment = parseAttachment(ws);
          if (!attachment || !attachment.syncStreamId) continue;
          if (excludeSocketId !== undefined && attachment.socketId === excludeSocketId) continue;
          try {
            for (const change of changes) {
              ws.send(
                encodeHibernationRPCEvent(attachment.syncStreamId, {
                  type: "delta",
                  change,
                }),
              );
            }
          } catch {
            // Best-effort broadcast: a socket closing concurrently will clean up in webSocketClose.
          }
        }
      },
      onBroadcastRosterUpdated: (accountId, event) => {
        for (const ws of this.ctx.getWebSockets()) {
          const attachment = parseAttachment(ws);
          if (!attachment || attachment.accountId !== accountId) continue;
          ws.serializeAttachment({ ...attachment, role: event.role });
          if (!attachment.syncStreamId) continue;
          try {
            ws.send(
              encodeHibernationRPCEvent(attachment.syncStreamId, {
                type: "roster_updated",
                workspaceKey: event.workspaceKey,
                role: event.role,
              }),
            );
          } catch {
            // Best-effort notification to a closing socket.
          }
        }
      },
      onCloseMemberSockets: (accountId, reason) => {
        for (const ws of this.ctx.getWebSockets()) {
          const attachment = parseAttachment(ws);
          if (!attachment || attachment.accountId !== accountId) continue;
          try {
            ws.close(4403, reason);
          } catch {
            // Ignore close errors on already-closing sockets.
          }
        }
      },
      onCloseAllSockets: (reason) => {
        for (const ws of this.ctx.getWebSockets()) {
          try {
            ws.close(4404, reason);
          } catch {
            // Ignore close errors on already-closing sockets.
          }
        }
      },
      onPurgeStorage: async () => {
        this.migratedInInstance = false;
        this.syncedD1InInstance = false;
        await this.ctx.storage.deleteAll();
      },
    });
    this.wsRpcHandler = new WebSocketRPCHandler(workspaceSyncRouter, {
      plugins: [new HibernationPlugin()],
    });
    this.httpRpcHandler = new FetchRPCHandler(workspaceSyncRouter);
  }

  /** Ensures SQLite migrations run once inside `blockConcurrencyWhile` before any read or write. */
  private async ensureMigrated(): Promise<void> {
    if (this.migratedInInstance) return;
    await this.ctx.blockConcurrencyWhile(async () => {
      if (this.migratedInInstance) return;
      this.kernel.ensureMigrated();
      this.migratedInInstance = true;
    });
  }

  /**
   * Ensures migrations have run and reconciles the local roster against D1 when waking cold
   * or when the caller reports a newer `expectedRosterVersion`.
   */
  private async ensureReady(workspaceId: string, expectedRosterVersion?: number): Promise<void> {
    await this.ensureMigrated();
    const localVersion = this.kernel.getRosterVersion();
    const needsSync =
      !this.syncedD1InInstance ||
      localVersion === 0 ||
      (expectedRosterVersion !== undefined && expectedRosterVersion > localVersion);

    if (!needsSync) return;

    const db = openDatabase(this.env.DB);
    const snapshot = await readWorkspaceRosterSnapshot(db, workspaceId, (ids) =>
      readAccountProfiles(db, ids),
    );
    this.syncedD1InInstance = true;
    if (snapshot) {
      await this.kernel.applyRosterSnapshot(snapshot, { init: localVersion === 0 });
    }
  }

  async initWorkspace(snapshot: WorkspaceRosterSnapshot): Promise<void> {
    await this.ensureMigrated();
    await this.kernel.applyRosterSnapshot(snapshot, { init: true });
    this.syncedD1InInstance = true;
  }

  async pushRoster(snapshot: WorkspaceRosterSnapshot): Promise<void> {
    await this.ensureMigrated();
    await this.kernel.applyRosterSnapshot(snapshot);
    this.syncedD1InInstance = true;
  }

  async notifyWorkspaceDeleted(snapshot: WorkspaceRosterSnapshot): Promise<void> {
    await this.ensureMigrated();
    await this.kernel.applyRosterSnapshot(snapshot);
    this.syncedD1InInstance = true;
  }

  async notifyWorkspaceRestored(snapshot: WorkspaceRosterSnapshot): Promise<void> {
    await this.ensureMigrated();
    await this.kernel.applyRosterSnapshot(snapshot);
    this.syncedD1InInstance = true;
  }

  async notifyWorkspacePurged(): Promise<void> {
    await this.ensureMigrated();
    await this.kernel.purgeWorkspace();
  }

  async syncRosterFromD1(workspaceId: string): Promise<boolean> {
    await this.ensureMigrated();
    const localVersion = this.kernel.getRosterVersion();
    const db = openDatabase(this.env.DB);
    const snapshot = await readWorkspaceRosterSnapshot(db, workspaceId, (ids) =>
      readAccountProfiles(db, ids),
    );
    this.syncedD1InInstance = true;
    if (!snapshot) return false;
    return this.kernel.applyRosterSnapshot(snapshot, { init: localVersion === 0 });
  }

  /** Runs an on-demand module query (e.g. `tasks.resolveByNumber`) in-process from `sigo-server`, returning JSON. */
  async queryJson(input: {
    readonly workspaceId: string;
    readonly accountId: string;
    readonly type: string;
    readonly payloadJson: string;
    readonly expectedRosterVersion?: number | undefined;
  }): Promise<string> {
    await this.ensureReady(input.workspaceId, input.expectedRosterVersion);
    try {
      const result = await this.kernel.query({
        accountId: input.accountId,
        type: input.type,
        payload: JSON.parse(input.payloadJson) as unknown,
      });
      return JSON.stringify(result ?? null);
    } catch (error) {
      // Preserve a missing or inaccessible candidate across the Durable Object RPC boundary.
      if (error instanceof WorkspaceStoreError && error.code === "NOT_FOUND") return "null";
      throw error;
    }
  }

  /** Query member role and canonical key for peer DOs (e.g. `CollabRoom` in SIGO-651). */
  async getMemberState(
    workspaceId: string,
    accountId: string,
  ): Promise<{ readonly role: WorkspaceRole; readonly workspaceKey: string } | null> {
    await this.ensureReady(workspaceId);
    const role = this.kernel.getMemberRole(accountId);
    if (!role) return null;
    return { role, workspaceKey: this.kernel.getWorkspaceKey() };
  }

  async registerRoom(input: {
    readonly roomId: string;
    readonly entityType: string;
    readonly entityId: string;
    readonly isOpen?: boolean | undefined;
  }): Promise<void> {
    await this.ensureMigrated();
    this.kernel.registerRoom(input);
  }

  async setRoomOpen(roomId: string, open: boolean): Promise<void> {
    await this.ensureMigrated();
    this.kernel.setRoomOpen(roomId, open);
  }

  async unregisterRoom(roomId: string): Promise<void> {
    await this.ensureMigrated();
    this.kernel.unregisterRoom(roomId);
  }

  async listRooms(filter?: {
    readonly entityType?: string;
    readonly entityId?: string;
    readonly openOnly?: boolean;
  }): Promise<WorkspaceRoomRecord[]> {
    await this.ensureMigrated();
    return this.kernel.listRooms(filter);
  }

  /** Evaluates member role and entity body state for `CollabRoom` self-admission (ADR-0060). */
  async getCollabAdmission(
    workspaceId: string,
    accountId: string,
    entityType: string,
    entityId: string,
    bodyKind: string,
  ): Promise<CollabAdmissionResult> {
    await this.ensureReady(workspaceId);
    const member = this.kernel.getMemberInfo(accountId);
    if (!member) return { allowed: false, reason: "not_member" };
    const bodyState = this.kernel.getEntityBodyState(entityType, entityId, bodyKind);
    if (!bodyState.exists || bodyState.deleted) {
      return { allowed: false, reason: bodyState.deleted ? "entity_deleted" : "entity_not_found" };
    }
    return {
      allowed: true,
      role: member.role,
      displayName: member.name,
      seedMarkdown: bodyState.seedMarkdown,
    };
  }

  /** Reads optional markdown seed for a cold `CollabRoom` wake (Bot/API/import bodies only). */
  async getCollabSeedMarkdown(
    workspaceId: string,
    entityType: string,
    entityId: string,
    bodyKind: string,
  ): Promise<string | null> {
    await this.ensureReady(workspaceId);
    const bodyState = this.kernel.getEntityBodyState(entityType, entityId, bodyKind);
    if (!bodyState.exists || bodyState.deleted) return null;
    return bodyState.seedMarkdown;
  }

  /** Writes a derived markdown snapshot from `CollabRoom` back to the owning content module and broadcasts it. */
  async applyBodyMarkdownSnapshot(
    workspaceId: string,
    input: {
      readonly entityType: string;
      readonly entityId: string;
      readonly bodyKind: string;
      readonly markdown: string;
    },
  ): Promise<boolean> {
    await this.ensureReady(workspaceId);
    return this.kernel.applyEntityBodySnapshot(input);
  }

  /** Persists a closed Description revision in `collab_revisions` (offloading oversized bodies to R2). */
  async recordCollabRevision(
    workspaceId: string,
    input: {
      readonly roomId: string;
      readonly entityType: string;
      readonly entityId: string;
      readonly markdown: string;
      readonly editorAccountIds: readonly string[];
      readonly editorNames?: Readonly<Record<string, string>> | undefined;
    },
  ): Promise<CollabRevisionSummary> {
    await this.ensureReady(workspaceId);
    const editorNames: Record<string, string> = { ...input.editorNames };
    for (const accountId of input.editorAccountIds) {
      if (editorNames[accountId]?.trim()) continue;
      const memberName = this.kernel.getMemberInfo(accountId)?.name?.trim();
      if (memberName) {
        editorNames[accountId] = memberName;
      }
    }
    return this.revisions.recordRevision({
      workspaceId,
      roomId: input.roomId,
      entityType: input.entityType,
      entityId: input.entityId,
      markdown: input.markdown,
      editorAccountIds: input.editorAccountIds,
      ...(Object.keys(editorNames).length > 0 && { editorNames }),
      now: Date.now(),
    });
  }

  /** Lists Description revisions for a room (newest first). */
  async listCollabRevisions(
    workspaceId: string,
    roomId: string,
    limit?: number,
  ): Promise<CollabRevisionSummary[]> {
    await this.ensureReady(workspaceId);
    return this.revisions.listRevisions(roomId, limit);
  }

  /** Reads a single Description revision (including R2-stored bodies). */
  async getCollabRevision(
    workspaceId: string,
    revisionId: string,
    roomId?: string,
  ): Promise<CollabRevisionDetail | null> {
    await this.ensureReady(workspaceId);
    return this.revisions.getRevision(revisionId, roomId);
  }

  override async fetch(request: Request): Promise<Response> {
    const workspaceId = request.headers.get(WORKSPACE_STORE_HEADER_WORKSPACE_ID);
    const accountId = request.headers.get(WORKSPACE_STORE_HEADER_ACCOUNT_ID);
    if (!workspaceId || !accountId) {
      return new Response(null, { status: 404 });
    }
    const rawRosterVersion = request.headers.get(WORKSPACE_STORE_HEADER_ROSTER_VERSION);
    const parsedVersion = rawRosterVersion ? Number.parseInt(rawRosterVersion, 10) : undefined;
    const expectedRosterVersion =
      parsedVersion !== undefined && Number.isFinite(parsedVersion) ? parsedVersion : undefined;

    await this.ensureReady(workspaceId, expectedRosterVersion);

    const role = this.kernel.getMemberRole(accountId);
    if (request.headers.get("Upgrade")?.toLowerCase() === "websocket") {
      if (!role) return new Response(null, { status: 404 });
      const pair = new WebSocketPair();
      const client = pair[0];
      const server = pair[1];
      this.ctx.acceptWebSocket(server);
      const attachment: SocketAttachment = {
        socketId: crypto.randomUUID(),
        workspaceId,
        accountId,
        role,
        syncStreamId: null,
      };
      server.serializeAttachment(attachment);
      const headers = new Headers();
      if (hasProtocol(request, WORKSPACE_SYNC_PROTOCOL)) {
        headers.set("Sec-WebSocket-Protocol", WORKSPACE_SYNC_PROTOCOL);
      }
      return new Response(null, { status: 101, webSocket: client, headers });
    }

    const prefix = workspaceSyncRpcBasePath(workspaceId);
    const result = await this.httpRpcHandler.handle(request, {
      prefix,
      context: {
        kernel: this.kernel,
        accountId,
      },
    });
    return result.matched ? result.response : new Response(null, { status: 404 });
  }

  override async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    const attachment = parseAttachment(ws);
    if (!attachment) {
      ws.close(1008, "invalid_session");
      return;
    }
    await this.ensureReady(attachment.workspaceId);
    const currentRole = this.kernel.getMemberRole(attachment.accountId);
    if (!currentRole) {
      ws.close(4403, "member_removed");
      return;
    }
    if (currentRole !== attachment.role) {
      ws.serializeAttachment({ ...attachment, role: currentRole });
    }
    await this.wsRpcHandler.message(ws, message, {
      context: {
        kernel: this.kernel,
        accountId: attachment.accountId,
        socketId: attachment.socketId,
        onSyncStreamOpened: (streamId, initial) => {
          const latest = parseAttachment(ws) ?? attachment;
          ws.serializeAttachment({ ...latest, syncStreamId: streamId });
          for (const event of buildInitialSyncEvents(initial)) {
            ws.send(encodeHibernationRPCEvent(streamId, event));
          }
        },
      },
    });
  }

  override webSocketClose(ws: WebSocket): void {
    this.wsRpcHandler.close(ws);
  }

  override webSocketError(ws: WebSocket): void {
    this.wsRpcHandler.close(ws);
  }

  override async alarm(): Promise<void> {
    await this.ensureMigrated();
    await this.kernel.onAlarm();
  }
}

/** Creates the in-process `WorkspaceStorePort` bridging D1 control-plane commits into each Workspace's DO. */
export function createWorkspaceStorePort(
  namespace: DurableObjectNamespace<WorkspaceStore>,
): WorkspaceStorePort {
  return {
    initWorkspace: (snapshot) => namespace.getByName(snapshot.workspaceId).initWorkspace(snapshot),
    pushRoster: (snapshot) => namespace.getByName(snapshot.workspaceId).pushRoster(snapshot),
    notifyWorkspaceDeleted: (snapshot) =>
      namespace.getByName(snapshot.workspaceId).notifyWorkspaceDeleted(snapshot),
    notifyWorkspaceRestored: (snapshot) =>
      namespace.getByName(snapshot.workspaceId).notifyWorkspaceRestored(snapshot),
    notifyWorkspacePurged: (workspaceId) =>
      namespace.getByName(workspaceId).notifyWorkspacePurged(),
  };
}
