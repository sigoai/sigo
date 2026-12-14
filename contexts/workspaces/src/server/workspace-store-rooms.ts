import type { SqliteStore } from "@sigo/sqlite-store";

import { roomRowSchema } from "./workspace-store-kernel-sql.ts";
import type { WorkspaceRoomRecord, WorkspaceRoomRegistry } from "./workspace-store-kernel-types.ts";

// The `ws_rooms` registry: tracks open collab rooms per entity so a room can be found again after a
// Durable Object restart.

export function createRoomsRegistry(deps: {
  readonly store: SqliteStore;
  readonly now: () => number;
  readonly ensureMigrated: () => void;
}): WorkspaceRoomRegistry {
  return {
    register: ({ roomId, entityType, entityId, isOpen }) => {
      deps.ensureMigrated();
      if (isOpen !== undefined) {
        deps.store.run(
          `INSERT INTO ws_rooms (room_id, entity_type, entity_id, is_open, created_at)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(room_id) DO UPDATE SET
             entity_type = excluded.entity_type,
             entity_id = excluded.entity_id,
             is_open = excluded.is_open`,
          roomId,
          entityType,
          entityId,
          isOpen ? 1 : 0,
          deps.now(),
        );
        return;
      }
      deps.store.run(
        `INSERT INTO ws_rooms (room_id, entity_type, entity_id, is_open, created_at)
         VALUES (?, ?, ?, 0, ?)
         ON CONFLICT(room_id) DO UPDATE SET
           entity_type = excluded.entity_type,
           entity_id = excluded.entity_id`,
        roomId,
        entityType,
        entityId,
        deps.now(),
      );
    },
    setOpen: (roomId, open) => {
      deps.ensureMigrated();
      deps.store.run("UPDATE ws_rooms SET is_open = ? WHERE room_id = ?", open ? 1 : 0, roomId);
    },
    unregister: (roomId) => {
      deps.ensureMigrated();
      deps.store.run("DELETE FROM ws_rooms WHERE room_id = ?", roomId);
    },
    list: (filter) => {
      deps.ensureMigrated();
      const clauses: string[] = [];
      const bindings: string[] = [];
      if (filter?.entityType !== undefined) {
        clauses.push("entity_type = ?");
        bindings.push(filter.entityType);
      }
      if (filter?.entityId !== undefined) {
        clauses.push("entity_id = ?");
        bindings.push(filter.entityId);
      }
      if (filter?.openOnly === true) {
        clauses.push("is_open = 1");
      }
      const whereSql = clauses.length > 0 ? ` WHERE ${clauses.join(" AND ")}` : "";
      const rawRows = deps.store.all(
        `SELECT room_id, entity_type, entity_id, is_open, created_at FROM ws_rooms${whereSql} ORDER BY created_at ASC`,
        ...bindings,
      );
      return rawRows.map((raw): WorkspaceRoomRecord => {
        const parsed = roomRowSchema.parse(raw);
        return {
          roomId: parsed.room_id,
          entityType: parsed.entity_type,
          entityId: parsed.entity_id,
          isOpen: parsed.is_open === 1,
          createdAt: parsed.created_at,
        };
      });
    },
  };
}
