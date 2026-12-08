import type { NamespaceMigrationSet } from "@sigo/sqlite-store";

import { CONNECTORS_NAMESPACE, CONNECTORS_TABLE_PREFIX } from "../contract.ts";

/**
 * Forward-only namespaced SQLite migrations for `@sigo/connectors` inside `bots.sqlite`.
 * Every table and index strictly begins with `conn_` (enforced at startup by `@sigo/sqlite-store`).
 */
export const CONNECTOR_MIGRATIONS: NamespaceMigrationSet = {
  namespace: CONNECTORS_NAMESPACE,
  prefix: CONNECTORS_TABLE_PREFIX,
  migrations: [
    {
      version: 1,
      name: "connectors_initial_schema",
      sql: `
        CREATE TABLE conn_connections (
          id TEXT PRIMARY KEY,
          environment_id TEXT NOT NULL,
          connector_id TEXT NOT NULL,
          kind TEXT NOT NULL,
          display_name TEXT NOT NULL,
          external_account_id TEXT NOT NULL,
          external_account_label TEXT NOT NULL,
          api_base_url TEXT NOT NULL,
          scopes_json TEXT NOT NULL,
          status TEXT NOT NULL,
          last_error TEXT,
          mcp_server_url TEXT,
          key_version INTEGER,
          wrapped_dek TEXT,
          dek_iv TEXT,
          dek_tag TEXT,
          secret_ciphertext TEXT,
          secret_iv TEXT,
          secret_tag TEXT,
          authorized_at INTEGER,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          UNIQUE (environment_id, connector_id, external_account_id)
        );

        CREATE INDEX conn_connections_env_idx
          ON conn_connections (environment_id, connector_id, updated_at DESC);

        CREATE TABLE conn_oauth_states (
          state TEXT PRIMARY KEY,
          environment_id TEXT NOT NULL,
          connector_id TEXT NOT NULL,
          bot_id TEXT,
          code_verifier TEXT NOT NULL,
          redirect_uri TEXT NOT NULL,
          return_to TEXT NOT NULL,
          api_base_url TEXT NOT NULL,
          oauth_token_url TEXT NOT NULL,
          client_id TEXT NOT NULL,
          scopes_json TEXT NOT NULL,
          grant_level TEXT,
          own_write_auto INTEGER NOT NULL DEFAULT 1,
          expires_at INTEGER NOT NULL,
          created_at INTEGER NOT NULL
        );

        CREATE INDEX conn_oauth_states_exp_idx
          ON conn_oauth_states (expires_at);

        CREATE TABLE conn_grants (
          bot_id TEXT NOT NULL,
          connection_id TEXT NOT NULL,
          level TEXT NOT NULL,
          own_write_auto INTEGER NOT NULL DEFAULT 1,
          updated_at INTEGER NOT NULL,
          PRIMARY KEY (bot_id, connection_id),
          FOREIGN KEY (connection_id) REFERENCES conn_connections(id) ON DELETE CASCADE
        );

        CREATE INDEX conn_grants_conn_idx
          ON conn_grants (connection_id);

        CREATE TABLE conn_mcp_manifests (
          connection_id TEXT PRIMARY KEY,
          server_url TEXT NOT NULL,
          server_name TEXT NOT NULL,
          manifest_hash TEXT NOT NULL,
          tools_json TEXT NOT NULL,
          has_drift INTEGER NOT NULL DEFAULT 0,
          approved_at INTEGER NOT NULL,
          approved_by TEXT NOT NULL,
          last_checked_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          FOREIGN KEY (connection_id) REFERENCES conn_connections(id) ON DELETE CASCADE
        );
      `,
    },
  ],
};
