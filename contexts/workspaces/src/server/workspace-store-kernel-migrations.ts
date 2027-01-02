import type { NamespaceMigrationSet } from "@sigo/sqlite-store";
import { syncStoreSchemaSql } from "@sigo/sync-store";

// Preserve the original namespace, prefix, and migration versions for existing objects.
const syncSql = syncStoreSchemaSql("ws_");

/**
 * Moves retained history to a new sync contract version by raising the minimum retained sequence to
 * the current one: any client that is behind catches up from a snapshot and never receives a change
 * in an older shape (ADR-0090). Mutation receipts keep deduplicating, but no longer repeat their
 * changes. Every raised contract version needs one migration named by `contractHistoryMigrationName`:
 * this one, or one that rewrites the retained payloads into the new shape.
 */
function dropHistoryBeforeContract(contractVersion: number): { name: string; sql: string } {
  return {
    name: contractHistoryMigrationName(contractVersion),
    sql: `
      DELETE FROM ws_changes;
      UPDATE ws_mutations SET changes_json = '[]';
    `,
  };
}

export function contractHistoryMigrationName(contractVersion: number): string {
  return `migrate_history_to_sync_contract_v${String(contractVersion)}`;
}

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
    { version: 6, ...dropHistoryBeforeContract(2) },
    { version: 7, name: "add_change_audience", sql: syncSql.addChangeAudience },
    { version: 8, ...dropHistoryBeforeContract(3) },
    { version: 9, name: "add_change_never_shared", sql: syncSql.addChangeNeverShared },
    { version: 10, ...dropHistoryBeforeContract(4) },
    { version: 11, ...dropHistoryBeforeContract(5) },
    {
      version: 12,
      name: "move_comment_alarm",
      sql: "UPDATE ws_alarms SET owner='comments:forget' WHERE owner='task-comments:forget';",
    },
    {
      version: 13,
      name: "scope_workspace_receipts",
      sql: `
        ALTER TABLE ws_mutations RENAME TO ws_original_mutations;
        CREATE TABLE ws_mutations (
          recovery_generation INTEGER NOT NULL DEFAULT 1 CHECK (recovery_generation > 0),
          mutation_id TEXT NOT NULL,
          mutation_type TEXT NOT NULL,
          actor_account_id TEXT NOT NULL,
          seq INTEGER NOT NULL,
          result_json TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          changes_json TEXT NOT NULL DEFAULT '[]',
          PRIMARY KEY(recovery_generation, mutation_id)
        );
        INSERT INTO ws_mutations SELECT 1,mutation_id,mutation_type,actor_account_id,seq,result_json,created_at,changes_json FROM ws_original_mutations;
        DROP TABLE ws_original_mutations;
        CREATE INDEX ws_mutations_created_at_idx ON ws_mutations (created_at);
      `,
    },
    {
      version: 14,
      name: "pin_workspace_capture",
      sql: "CREATE TABLE ws_capture_index(point_id TEXT NOT NULL,name TEXT PRIMARY KEY,rows INTEGER NOT NULL);",
    },
    { version: 15, ...dropHistoryBeforeContract(6) },
    { version: 16, ...dropHistoryBeforeContract(7) },
    {
      version: 17,
      name: "pause_workspace_members",
      sql: "ALTER TABLE ws_roster ADD COLUMN paused INTEGER NOT NULL DEFAULT 0 CHECK (paused = 0 OR (paused = 1 AND role = 'member'));",
    },
    { version: 18, ...dropHistoryBeforeContract(8) },
    { version: 19, ...dropHistoryBeforeContract(9) },
  ],
};
