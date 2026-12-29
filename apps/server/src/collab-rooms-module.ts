import {
  COLLAB_ATTACHMENT_SWEEP_INTERVAL_MS,
  extractWorkspaceAttachmentIds,
  formatCollabRoomObjectName,
  workspaceAttachmentR2Prefix,
} from "@sigo/collab/schema";
import {
  COLLAB_REVISIONS_MIGRATIONS,
  CollabAttachmentRefStore,
  CollabRevisionStore,
  writeEntityAttachmentRefs,
  type CollabBlobStoragePort,
} from "@sigo/collab/server";
import type { SqliteStore } from "@sigo/sqlite-store";
import type { WorkspaceContentModule } from "@sigo/workspaces/server";

import type { CollabRoom } from "./collab-room.ts";

// Bridges `WorkspaceStore` lifecycle hooks and its `ws_rooms` registry to `CollabRoom` Durable Objects,
// and owns the `collab_revisions` table + R2 overflow cleanup (ADR-0060).
// Never imports `@sigo/tasks/*` or `yjs`.

export function createR2CollabBlobStorage(bucket: R2Bucket): CollabBlobStoragePort {
  return {
    async put(key, value) {
      await bucket.put(key, value, {
        httpMetadata: { contentType: "application/json" },
      });
    },
    async get(key) {
      const object = await bucket.get(key);
      if (!object) return null;
      return object.text();
    },
    async delete(key) {
      await bucket.delete(key);
    },
  };
}

export const REVISION_SWEEP = "collab:revision-sweep";
export const REVISION_SWEEP_INTERVAL_MS = 86_400_000;

export const COLLAB_ATTACHMENT_SWEEP_ALARM_OWNER = "collab:attachment-sweep";

export function createCollabRevisionStore(
  store: SqliteStore,
  cloudStorage?: R2Bucket,
): CollabRevisionStore {
  return new CollabRevisionStore(store, {
    skipMigrations: true,
    ...(cloudStorage !== undefined && { blobStorage: createR2CollabBlobStorage(cloudStorage) }),
  });
}

export function createCollabAttachmentRefStore(
  store: SqliteStore,
  cloudStorage?: R2Bucket,
): CollabAttachmentRefStore {
  return new CollabAttachmentRefStore(store, {
    skipMigrations: true,
    ...(cloudStorage !== undefined && { blobStorage: createR2CollabBlobStorage(cloudStorage) }),
  });
}

export function createCollabRoomsWorkspaceModule(deps: {
  readonly collabRooms: DurableObjectNamespace<CollabRoom>;
  readonly cloudStorage?: R2Bucket | undefined;
}): WorkspaceContentModule {
  const { collabRooms, cloudStorage } = deps;

  return {
    name: "collab-rooms",
    migrations: COLLAB_REVISIONS_MIGRATIONS,
    hooks: {
      async onMemberRemoved(ctx, event) {
        const rooms = ctx.rooms.list({ openOnly: true });
        await Promise.allSettled(
          rooms.map((room) =>
            collabRooms
              .getByName(formatCollabRoomObjectName(ctx.workspaceId, room.roomId))
              .disconnectMember(event.accountId, "member_removed"),
          ),
        );
      },

      async onMemberRoleChanged(ctx, event) {
        const rooms = ctx.rooms.list({ openOnly: true });
        await Promise.allSettled(
          rooms.map((room) =>
            collabRooms
              .getByName(formatCollabRoomObjectName(ctx.workspaceId, room.roomId))
              .updateMemberRole(event.accountId, event.nextRole),
          ),
        );
      },

      async onEntityDeleted(ctx, event) {
        const rooms = ctx.rooms.list({
          entityType: event.entityType,
          entityId: event.entityId,
          openOnly: true,
        });
        if (event.entityType === "document") {
          // Soft-deleted Documents switch open rooms to read-only without closing with `4404`
          // so immediate undo or restore resumes live editing seamlessly (ADR-0069).
          await Promise.allSettled(
            rooms.map((room) =>
              collabRooms
                .getByName(formatCollabRoomObjectName(ctx.workspaceId, room.roomId))
                .setEntityDeleted(true),
            ),
          );
          return;
        }
        await Promise.allSettled(
          rooms.map((room) =>
            collabRooms
              .getByName(formatCollabRoomObjectName(ctx.workspaceId, room.roomId))
              .closeAllConnections("entity_deleted"),
          ),
        );
      },

      async onEntityRestored(ctx, event) {
        if (event.entityType !== "document") return;
        const rooms = ctx.rooms.list({
          entityType: event.entityType,
          entityId: event.entityId,
          openOnly: true,
        });
        await Promise.allSettled(
          rooms.map((room) =>
            collabRooms
              .getByName(formatCollabRoomObjectName(ctx.workspaceId, room.roomId))
              .setEntityDeleted(false),
          ),
        );
      },

      async onEntityPurged(ctx, event) {
        const rooms = ctx.rooms.list({
          entityType: event.entityType,
          entityId: event.entityId,
        });
        const results = await Promise.allSettled(
          rooms.map(async (room) => {
            await collabRooms
              .getByName(formatCollabRoomObjectName(ctx.workspaceId, room.roomId))
              .purgeStorage();
            ctx.rooms.unregister(room.roomId);
          }),
        );
        const failures = results.flatMap((result) =>
          result.status === "rejected" ? [result.reason] : [],
        );
        if (failures.length > 0)
          throw new AggregateError(failures, "Could not purge entity rooms.");
        const revisions = createCollabRevisionStore(ctx.store, cloudStorage);
        await revisions.purgeEntityRevisions(event.entityType, event.entityId);
        if (!revisions.hasRevisionWork()) await ctx.cancelAlarm(REVISION_SWEEP);
        const attachmentRefs = createCollabAttachmentRefStore(ctx.store, cloudStorage);
        attachmentRefs.clearEntityAttachmentRefs(event.entityType, event.entityId);
      },

      async onWorkspaceDeleted(ctx) {
        const rooms = ctx.rooms.list({ openOnly: true });
        await Promise.allSettled(
          rooms.map((room) =>
            collabRooms
              .getByName(formatCollabRoomObjectName(ctx.workspaceId, room.roomId))
              .closeAllConnections("workspace_deleted"),
          ),
        );
      },

      async onWorkspacePurged(ctx) {
        const rooms = ctx.rooms.list();
        const results = await Promise.allSettled(
          rooms.map(async (room) => {
            await collabRooms
              .getByName(formatCollabRoomObjectName(ctx.workspaceId, room.roomId))
              .purgeStorage();
            ctx.rooms.unregister(room.roomId);
          }),
        );
        const failures = results.flatMap((result) =>
          result.status === "rejected" ? [result.reason] : [],
        );
        if (failures.length) throw new AggregateError(failures, "Could not purge Workspace rooms.");
        const revisions = createCollabRevisionStore(ctx.store, cloudStorage);
        await revisions.purgeAllRevisions();
        const attachmentRefs = createCollabAttachmentRefStore(ctx.store, cloudStorage);
        attachmentRefs.purgeAll();
        if (cloudStorage) {
          const prefix = workspaceAttachmentR2Prefix(ctx.workspaceId);
          let cursor: string | undefined;
          for (;;) {
            const listed = await cloudStorage.list({
              prefix,
              ...(cursor !== undefined && { cursor }),
            });
            if (listed.objects.length > 0) {
              await cloudStorage.delete(listed.objects.map((object) => object.key));
            }
            if (!listed.truncated || !listed.cursor) break;
            cursor = listed.cursor;
          }
        }
      },
    },
    onSyncTextReferences({ tx, workspaceId, now }, { entityType, entityId, markdown }) {
      writeEntityAttachmentRefs(tx, {
        entityType,
        entityId,
        attachmentIds: extractWorkspaceAttachmentIds(markdown, workspaceId),
        now,
      });
    },

    async onAlarm(ctx) {
      if (!ctx.store.get("SELECT 1 FROM ws_alarms WHERE owner=?", REVISION_SWEEP)) {
        const revisions = createCollabRevisionStore(ctx.store, cloudStorage);
        if (revisions.hasRevisionWork()) {
          let delay = 60_000;
          try {
            delay = (await revisions.sweepRevisions(ctx.now)) ? 1_000 : REVISION_SWEEP_INTERVAL_MS;
          } finally {
            if (revisions.hasRevisionWork())
              await ctx.scheduleAlarm(REVISION_SWEEP, ctx.now + delay);
          }
        }
      }
      const pendingSweep = ctx.store.get(
        "SELECT 1 FROM ws_alarms WHERE owner = ?",
        COLLAB_ATTACHMENT_SWEEP_ALARM_OWNER,
      );
      if (pendingSweep) return;
      const attachmentRefs = createCollabAttachmentRefStore(ctx.store, cloudStorage);
      if (!attachmentRefs.hasRefs()) return;
      await attachmentRefs.sweepUnreferenced({
        workspaceId: ctx.workspaceId,
        now: ctx.now,
      });
      if (attachmentRefs.hasRefs()) {
        await ctx.scheduleAlarm(
          COLLAB_ATTACHMENT_SWEEP_ALARM_OWNER,
          ctx.now + COLLAB_ATTACHMENT_SWEEP_INTERVAL_MS,
        );
      }
    },
  };
}
