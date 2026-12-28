import type { NamespaceMigrationSet } from "@sigo/sqlite-store";

export interface SyncStoreTables {
  readonly meta: string;
  readonly changes: string;
  readonly mutations: string;
  readonly alarms: string;
}

export function syncStoreTables(prefix: string): SyncStoreTables {
  if (!/^[a-z][a-z0-9_]*_$/.test(prefix) || prefix.startsWith("sqlite_")) {
    throw new Error("Invalid sync store table prefix.");
  }
  return {
    meta: `${prefix}meta`,
    changes: `${prefix}changes`,
    mutations: `${prefix}mutations`,
    alarms: `${prefix}alarms`,
  };
}

/** The mutation changes column can be added at a separate version for an existing database. */
export function syncStoreSchemaSql(prefix: string): {
  readonly createTables: string;
  readonly addMutationChanges: string;
  readonly addChangeAudience: string;
  readonly addChangeNeverShared: string;
} {
  const { meta, changes, mutations, alarms } = syncStoreTables(prefix);
  return {
    createTables: `
      CREATE TABLE ${meta} (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      CREATE TABLE ${changes} (
        seq INTEGER PRIMARY KEY,
        collection TEXT NOT NULL,
        op TEXT NOT NULL,
        entity_id TEXT NOT NULL,
        payload TEXT,
        actor_account_id TEXT,
        created_at INTEGER NOT NULL
      );

      CREATE INDEX ${changes}_created_at_idx ON ${changes} (created_at);

      CREATE TABLE ${mutations} (
        mutation_id TEXT PRIMARY KEY,
        mutation_type TEXT NOT NULL,
        actor_account_id TEXT NOT NULL,
        seq INTEGER NOT NULL,
        result_json TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );

      CREATE INDEX ${mutations}_created_at_idx ON ${mutations} (created_at);

      CREATE TABLE ${alarms} (
        owner TEXT PRIMARY KEY,
        scheduled_at INTEGER NOT NULL
      );
    `,
    addMutationChanges: `ALTER TABLE ${mutations} ADD COLUMN changes_json TEXT NOT NULL DEFAULT '[]';`,
    addChangeAudience: `ALTER TABLE ${changes} ADD COLUMN audience_account_id TEXT;`,
    addChangeNeverShared: `ALTER TABLE ${changes} ADD COLUMN never_shared INTEGER NOT NULL DEFAULT 0;`,
  };
}

const DEFAULT_PREFIX = "sync_";
const sql = syncStoreSchemaSql(DEFAULT_PREFIX);
export const syncStoreMigrations: NamespaceMigrationSet = {
  namespace: "sync-store",
  prefix: DEFAULT_PREFIX,
  migrations: [
    {
      version: 1,
      name: "create_sync_store",
      sql: sql.createTables + sql.addMutationChanges,
    },
    { version: 2, name: "add_change_audience", sql: sql.addChangeAudience },
    { version: 3, name: "add_change_never_shared", sql: sql.addChangeNeverShared },
  ],
};
