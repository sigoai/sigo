import type { NamespaceMigrationSet } from "@sigo/sqlite-store";

// Kernel schema: metadata, roster mirror, counters, change log, mutation idempotency, room registry,
// and named alarms (ADR-0059).

export const WORKSPACE_STORE_KERNEL_MIGRATIONS: NamespaceMigrationSet = {
  namespace: "workspace-store",
  prefix: "ws_",
  migrations: [
    {
      version: 1,
      name: "create_workspace_store_kernel",
      sql: `
        CREATE TABLE ws_meta (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL
        );

        CREATE TABLE ws_roster (
          account_id TEXT PRIMARY KEY,
          role TEXT NOT NULL,
          updated_at INTEGER NOT NULL
        );

        CREATE TABLE ws_counters (
          name TEXT PRIMARY KEY,
          value INTEGER NOT NULL
        );

        CREATE TABLE ws_changes (
          seq INTEGER PRIMARY KEY,
          collection TEXT NOT NULL,
          op TEXT NOT NULL,
          entity_id TEXT NOT NULL,
          payload TEXT,
          actor_account_id TEXT,
          created_at INTEGER NOT NULL
        );

        CREATE INDEX ws_changes_created_at_idx ON ws_changes (created_at);

        CREATE TABLE ws_mutations (
          mutation_id TEXT PRIMARY KEY,
          mutation_type TEXT NOT NULL,
          actor_account_id TEXT NOT NULL,
          seq INTEGER NOT NULL,
          result_json TEXT NOT NULL,
          created_at INTEGER NOT NULL
        );

        CREATE INDEX ws_mutations_created_at_idx ON ws_mutations (created_at);

        CREATE TABLE ws_rooms (
          room_id TEXT PRIMARY KEY,
          entity_type TEXT NOT NULL,
          entity_id TEXT NOT NULL,
          created_at INTEGER NOT NULL
        );

        CREATE INDEX ws_rooms_entity_idx ON ws_rooms (entity_type, entity_id);

        CREATE TABLE ws_alarms (
          owner TEXT PRIMARY KEY,
          scheduled_at INTEGER NOT NULL
        );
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
      sql: `
        ALTER TABLE ws_mutations ADD COLUMN changes_json TEXT NOT NULL DEFAULT '[]';
      `,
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
