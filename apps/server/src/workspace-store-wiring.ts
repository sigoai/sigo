import { encodeHibernationRPCEvent } from "@orpc/server/hibernation";
import { createWorkspaceDocumentsModule } from "@sigo/documents/server";
import type { DurableObjectSqliteStorage, SqliteStore } from "@sigo/sqlite-store";
import { createTasksWorkspaceModule } from "@sigo/tasks/server";
import { workspaceRoleSchema } from "@sigo/workspaces/contract";
import {
  createProjectsWorkspaceModule,
  WorkspaceStoreKernel,
  type WorkspaceAlarmScheduler,
  type WorkspaceContentModule,
  type WorkspaceStorePort,
} from "@sigo/workspaces/server";
import { z } from "zod";

import type { CollabRoom } from "./collab-room.ts";
import { createCollabRoomsWorkspaceModule } from "./collab-rooms-module.ts";
import type { WorkspaceStore } from "./workspace-store.ts";

// Wiring for the per-Workspace `WorkspaceStore` Durable Object (ADR-0059): shared headers, the hibernation-safe
// socket attachment shape, bindings, alarm scheduler, content-module registry, and kernel construction.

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
export type SocketAttachment = z.infer<typeof socketAttachmentSchema>;

export function adaptStorage(storage: DurableObjectStorage): DurableObjectSqliteStorage {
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

export function parseAttachment(ws: WebSocket): SocketAttachment | null {
  const raw: unknown = ws.deserializeAttachment();
  const parsed = socketAttachmentSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

export function hasProtocol(request: Request, protocol: string): boolean {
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
export function defaultWorkspaceContentModules(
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

/** Creates the SQLite kernel with the DO's hibernating broadcast and lifecycle hooks. */
export function createWorkspaceStoreKernel(input: {
  readonly ctx: DurableObjectState;
  readonly store: SqliteStore;
  readonly modules: readonly WorkspaceContentModule[];
  readonly now: () => number;
  readonly resetPurgedState: () => void;
}): WorkspaceStoreKernel {
  const { ctx, store, modules, now, resetPurgedState } = input;
  return new WorkspaceStoreKernel({
    store,
    modules,
    now,
    alarmScheduler: createAlarmScheduler(ctx.storage),
    onBroadcastChanges: (changes, excludeSocketId) => {
      for (const ws of ctx.getWebSockets()) {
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
      for (const ws of ctx.getWebSockets()) {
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
      for (const ws of ctx.getWebSockets()) {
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
      for (const ws of ctx.getWebSockets()) {
        try {
          ws.close(4404, reason);
        } catch {
          // Ignore close errors on already-closing sockets.
        }
      }
    },
    onPurgeStorage: async () => {
      resetPurgedState();
      await ctx.storage.deleteAll();
    },
  });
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
