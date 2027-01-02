import { encodeHibernationRPCEvent } from "@orpc/server/hibernation";
import {
  documentComments,
  createWorkspaceDocumentsModule,
  importProjectDocument,
} from "@sigo/documents/server";
import { sendTaskMention } from "@sigo/notifications/gateway";
import { findEnvironmentLinkState } from "@sigo/relay/server";
import type { SqliteStore } from "@sigo/sqlite-store";
import { createTasksWorkspaceModule } from "@sigo/tasks/server";
import { readServedSyncContractVersion, workspaceRoleSchema } from "@sigo/workspaces/contract";
import {
  createProjectsWorkspaceModule,
  syncChangeFor,
  WorkspaceStoreKernel,
  writeMentionSummaries,
  type WorkspaceContentModule,
  type WorkspaceStorePort,
} from "@sigo/workspaces/server";
import { z } from "zod";

import type { CollabRoom } from "./collab-room.ts";
import { createCollabRoomsWorkspaceModule } from "./collab-rooms-module.ts";
import { openDatabase } from "./database.ts";
import type { SyncSocketTransport } from "./sync-socket-transport.ts";
import { durableSyncAlarmScheduler } from "./sync-store-durable-object.ts";
import { activeStore } from "./workspace-admission.ts";
import { workspaceCopyLifecycle } from "./workspace-explainer-copies.ts";
import { createWorkspaceExplainersModule } from "./workspace-explainer-sharing.ts";
import { type WorkspaceFileBindings, workspaceFileArchive } from "./workspace-files.ts";
import { membershipAlertModule } from "./workspace-store-membership-alerts.ts";
import type { WorkspaceStore } from "./workspace-store.ts";
import { workspaceSyncAdapter } from "./workspace-sync-steps.ts";

// Wiring for the per-Workspace `WorkspaceStore` Durable Object (ADR-0059): shared headers, the hibernation-safe
// socket attachment shape, bindings, alarm scheduler, content-module registry, and kernel construction.

export const WORKSPACE_STORE_HEADER_WORKSPACE_ID = "x-sigo-workspace-id";
export const WORKSPACE_STORE_HEADER_ACCOUNT_ID = "x-sigo-account-id";
export const WORKSPACE_STORE_HEADER_ROSTER_VERSION = "x-sigo-roster-version";
export const WORKSPACE_STORE_HEADER_CONTRACT_VERSION = "x-sigo-sync-contract-version";

/** What `sigo-server` admitted a sync request with; null when a header is missing. */
export function readStoreRequest(headers: Headers) {
  const workspaceId = headers.get(WORKSPACE_STORE_HEADER_WORKSPACE_ID);
  const accountId = headers.get(WORKSPACE_STORE_HEADER_ACCOUNT_ID);
  const contractVersion = readServedSyncContractVersion(
    headers.get(WORKSPACE_STORE_HEADER_CONTRACT_VERSION),
  );
  if (!workspaceId || !accountId || contractVersion === undefined) return null;
  const rosterVersion = Number.parseInt(
    headers.get(WORKSPACE_STORE_HEADER_ROSTER_VERSION) ?? "",
    10,
  );
  return {
    workspaceId,
    accountId,
    contractVersion,
    expectedRosterVersion: Number.isFinite(rosterVersion) ? rosterVersion : undefined,
  };
}

export interface WorkspaceStoreBindings extends WorkspaceFileBindings {
  WORKSPACE_GRANTS: DurableObjectNamespace<import("./workspace-grants.ts").WorkspaceGrants>;
  DB: D1Database;
  SIGO_SERVICE_ORIGIN?: string;
  EXPO_ACCESS_TOKEN?: string;
  CLOUD_STORAGE?: R2Bucket;
  EXPLAINER_CONTENT?: R2Bucket;
  COLLAB_ROOM?: DurableObjectNamespace<CollabRoom>;
  /** "1" validates every outgoing sync row. Set only in the local and test configuration. */
  SIGO_VERIFY_SYNC_CONTRACT?: string;
}

const socketAttachmentSchema = z.object({
  recoveryGeneration: z.int().positive().optional(),
  socketId: z.string().min(1),
  workspaceId: z.string().min(1),
  accountId: z.string().min(1),
  role: workspaceRoleSchema,
  contractVersion: z.number().int().positive(),
  syncStreamId: z.string().nullable(),
});
export type SocketAttachment = z.infer<typeof socketAttachmentSchema>;

export function memberCloseReason(attachment: SocketAttachment, store: SqliteStore) {
  const paused = store.get(
    "SELECT 1 FROM ws_roster WHERE account_id=? AND paused=1",
    attachment.accountId,
  );
  return paused && attachment.contractVersion >= 7 ? "member_paused" : "member_removed";
}

export function parseAttachment(ws: WebSocket): SocketAttachment | null {
  const raw: unknown = ws.deserializeAttachment();
  const parsed = socketAttachmentSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

/**
 * Default content modules registered in `WorkspaceStore`.
 * Stage 2 modules (`CollabRoom` hooks in SIGO-651, full Tasks in SIGO-652) plug into this list
 * through `WorkspaceContentModule` without calling one another directly.
 */
export function defaultWorkspaceContentModules(
  env: Omit<WorkspaceStoreBindings, "WORKSPACE_GRANTS">,
  bindingId?: string,
): readonly WorkspaceContentModule[] {
  return [
    createTasksWorkspaceModule({
      documentComments,
      sendAlert: async ({
        accountId,
        workspaceId,
        taskId,
        documentId,
        commentId,
        title,
        reason,
        text,
        through,
        state,
        deviceId,
      }) => {
        if (!env.SIGO_SERVICE_ORIGIN) return;
        await sendTaskMention(
          { db: openDatabase(env.DB), expoAccessToken: env.EXPO_ACCESS_TOKEN },
          {
            accountId,
            workspace: {
              service: env.SIGO_SERVICE_ORIGIN,
              workspaceId,
              taskId,
              ...(documentId && { documentId }),
              commentId,
              reason,
            },
            through,
            state,
            ...(deviceId && { deviceId }),
            title,
            text,
          },
        );
      },
      publishMentions: (workspaceId, summaries) =>
        writeMentionSummaries(openDatabase(env.DB), workspaceId, summaries),
      resolveEnvironment: async (id) => {
        const link = await findEnvironmentLinkState(openDatabase(env.DB), id);
        return link?.unlinking ? undefined : link;
      },
    }),
    membershipAlertModule(env),
    createWorkspaceDocumentsModule(),
    createProjectsWorkspaceModule(importProjectDocument),
    createWorkspaceExplainersModule(
      workspaceCopyLifecycle(env.EXPLAINER_CONTENT, workspaceFileArchive(env)),
    ),
    ...(env.COLLAB_ROOM
      ? [
          createCollabRoomsWorkspaceModule({
            bindingId,
            collabRooms: env.COLLAB_ROOM,
            cloudStorage: env.CLOUD_STORAGE,
            archive: workspaceFileArchive(env),
          }),
        ]
      : []),
  ];
}

/** Creates the SQLite kernel with the DO's hibernating broadcast and lifecycle hooks. */
export function createWorkspaceStoreKernel(input: {
  readonly recoveryGeneration: () => number;
  readonly ctx: DurableObjectState;
  readonly store: SqliteStore;
  readonly sockets: SyncSocketTransport<SocketAttachment>;
  readonly modules: readonly WorkspaceContentModule[];
  readonly verifyOutgoing: boolean;
  readonly now: () => number;
  readonly resetPurgedState: () => void;
}): WorkspaceStoreKernel {
  const { ctx, store, sockets, modules, verifyOutgoing, now, resetPurgedState } = input;
  return new WorkspaceStoreKernel({
    recoveryGeneration: input.recoveryGeneration,
    store,
    modules,
    verifyOutgoing,
    now,
    alarmScheduler: durableSyncAlarmScheduler(ctx.storage),
    onBroadcastChanges: (changes, excludeSocketId) => {
      sockets.broadcast(({ accountId, contractVersion }) => {
        const adapter = workspaceSyncAdapter(contractVersion);
        return changes.map((change) => ({
          type: "delta",
          ...(contractVersion >= 6 && { recoveryGeneration: input.recoveryGeneration() }),
          change: adapter.change(syncChangeFor(change, accountId)),
        }));
      }, excludeSocketId);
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
              ...(attachment.contractVersion >= 6 && {
                recoveryGeneration: input.recoveryGeneration(),
              }),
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
          ws.close(
            4403,
            reason === "member_paused" && attachment.contractVersion < 7
              ? "member_removed"
              : reason,
          );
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
      await ctx.storage.deleteAlarm();
      await ctx.storage.deleteAll();
      resetPurgedState();
    },
  });
}

/** Creates the in-process `WorkspaceStorePort` bridging D1 control-plane commits into each Workspace's DO. */
export function createWorkspaceStorePort(
  namespace: DurableObjectNamespace<WorkspaceStore>,
  grants: WorkspaceStoreBindings["WORKSPACE_GRANTS"],
): WorkspaceStorePort {
  return {
    beginPurge: (id, accountId, operationId) =>
      grants.getByName(id).begin(id, "purge", accountId ?? null, operationId),
    finishPurge: (id, token) => grants.getByName(id).finish(id, token),
    initWorkspace: async (snapshot) =>
      (await activeStore(namespace, grants, snapshot.workspaceId)).initWorkspace(snapshot),
    pushRoster: async (snapshot) =>
      (await activeStore(namespace, grants, snapshot.workspaceId)).pushRoster(snapshot),
    notifyWorkspaceDeleted: async (snapshot) =>
      (await activeStore(namespace, grants, snapshot.workspaceId)).notifyWorkspaceDeleted(snapshot),
    notifyWorkspaceRestored: async (snapshot) =>
      (await activeStore(namespace, grants, snapshot.workspaceId)).notifyWorkspaceRestored(
        snapshot,
      ),
    notifyWorkspacePurged: (workspaceId) =>
      grants.getByName(workspaceId).purgeBindings(workspaceId),
  };
}
