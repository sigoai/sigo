import type { NamespaceMigrationSet } from "@sigo/sqlite-store";
import { syncStoreSchemaSql } from "@sigo/sync-store";

// Preserve the original namespace, prefix, and migration versions for existing objects.
const syncSql = syncStoreSchemaSql("ws_");

export const WORKSPACE_STORE_KERNEL_MIGRATIONS: NamespaceMigrationSet = {
  namespace: "workspace-store",
  prefix: "ws_",
  migrations: [
    {
      version: 1,
      name: "create_workspace_store_kernel",
      sql: `
        ${syncSql.createTables}
        CREATE TABLE ws_roster (
          account_id TEXT PRIMARY KEY,
          role TEXT NOT NULL,
          updated_at INTEGER NOT NULL
        );

        CREATE TABLE ws_counters (
          name TEXT PRIMARY KEY,
          value INTEGER NOT NULL
        );

        CREATE TABLE ws_rooms (
          room_id TEXT PRIMARY KEY,
          entity_type TEXT NOT NULL,
          entity_id TEXT NOT NULL,
          created_at INTEGER NOT NULL
        );

        CREATE INDEX ws_rooms_entity_idx ON ws_rooms (entity_type, entity_id);
      `,
    },
    {
      version: 2,
      name: "add_ws_roster_display_name",
      sql: `
        ALTER TABLE ws_roster ADD COLUMN display_name TEXT;
      `,
    },
    {
      version: 3,
      name: "add_mutation_changes_json",
      sql: syncSql.addMutationChanges,
    },
    {
      version: 4,
      name: "add_ws_rooms_is_open",
      sql: `
        ALTER TABLE ws_rooms ADD COLUMN is_open INTEGER NOT NULL DEFAULT 0;
        CREATE INDEX ws_rooms_open_idx ON ws_rooms (is_open);
      `,
    },
    {
      version: 5,
      name: "add_ws_rooms_generation",
      sql: `
        ALTER TABLE ws_rooms ADD COLUMN generation INTEGER NOT NULL DEFAULT 1;
      `,
    },
  ],
};
