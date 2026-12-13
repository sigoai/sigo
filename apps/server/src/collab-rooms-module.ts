import { formatCollabRoomObjectName, workspaceAttachmentR2Prefix } from "@sigo/collab/schema";
import {
  COLLAB_REVISIONS_MIGRATIONS,
  CollabRevisionStore,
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
        httpMetadata: { contentType: "text/markdown; charset=utf-8" },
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

export function createCollabRevisionStore(
  store: SqliteStore,
  cloudStorage?: R2Bucket,
): CollabRevisionStore {
  return new CollabRevisionStore(store, {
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
        await Promise.allSettled(
          rooms.map((room) =>
            collabRooms
              .getByName(formatCollabRoomObjectName(ctx.workspaceId, room.roomId))
              .closeAllConnections("entity_deleted"),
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
        await Promise.allSettled(
          rooms.map((room) =>
            collabRooms
              .getByName(formatCollabRoomObjectName(ctx.workspaceId, room.roomId))
              .purgeStorage(),
          ),
        );
        const revisions = createCollabRevisionStore(ctx.store, cloudStorage);
        await revisions.purgeAllRevisions();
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
  };
}
