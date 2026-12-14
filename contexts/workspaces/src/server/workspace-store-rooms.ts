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
    register: ({ roomId, entityType, entityId, isOpen, generation }) => {
      deps.ensureMigrated();
      const insertGeneration = generation !== undefined ? Math.max(1, Math.trunc(generation)) : 1;
      const updates = ["entity_type = excluded.entity_type", "entity_id = excluded.entity_id"];
      if (isOpen !== undefined) {
        updates.push("is_open = excluded.is_open");
      }
      if (generation !== undefined) {
        updates.push("generation = excluded.generation");
      }
      deps.store.run(
        `INSERT INTO ws_rooms (room_id, entity_type, entity_id, is_open, generation, created_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(room_id) DO UPDATE SET
           ${updates.join(",\n           ")}`,
        roomId,
        entityType,
        entityId,
        isOpen ? 1 : 0,
        insertGeneration,
        deps.now(),
      );
    },
    setOpen: (roomId, open) => {
      deps.ensureMigrated();
      deps.store.run("UPDATE ws_rooms SET is_open = ? WHERE room_id = ?", open ? 1 : 0, roomId);
    },
    setGeneration: (roomId, generation) => {
      deps.ensureMigrated();
      const normalized = Math.max(1, Math.trunc(generation));
      deps.store.run("UPDATE ws_rooms SET generation = ? WHERE room_id = ?", normalized, roomId);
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
        `SELECT room_id, entity_type, entity_id, is_open, generation, created_at FROM ws_rooms${whereSql} ORDER BY created_at ASC`,
        ...bindings,
      );
      return rawRows.map((raw): WorkspaceRoomRecord => {
        const parsed = roomRowSchema.parse(raw);
        return {
          roomId: parsed.room_id,
          entityType: parsed.entity_type,
          entityId: parsed.entity_id,
          isOpen: parsed.is_open === 1,
          generation: parsed.generation,
          createdAt: parsed.created_at,
        };
      });
    },
  };
}
