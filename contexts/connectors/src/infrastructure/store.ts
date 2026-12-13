import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

import type { SqliteExecutor, SqliteStore } from "@sigo/sqlite-store";
import { z } from "zod";

import {
  connectionGrantLevelSchema,
  connectionStatusSchema,
  connectorKindSchema,
  mcpFrozenToolSchema,
  type BotMigrationGrantRecord,
  type ConnectionGrant,
  type ConnectionGrantLevel,
  type ConnectionStatus,
  type ConnectionView,
  type ConnectorKind,
  type FirstPartyConnectorId,
  type McpFrozenManifest,
} from "../contract.ts";
import {
  createConnectorVault,
  readVaultMasterKey,
  type ConnectorVault,
  type EncryptedSecretEnvelope,
} from "./vault.ts";

/** Plaintext credential payload stored envelope-encrypted inside `conn_connections`. */
export interface StoredConnectionSecret {
  readonly accessToken?: string | undefined;
  readonly refreshToken?: string | undefined;
  readonly tokenType?: string | undefined;
  readonly expiresAt?: number | undefined;
  readonly bearerToken?: string | undefined;
}

const storedConnectionSecretSchema: z.ZodType<StoredConnectionSecret> = z.object({
  accessToken: z.string().min(1).optional(),
  refreshToken: z.string().min(1).optional(),
  tokenType: z.string().min(1).optional(),
  expiresAt: z.number().int().optional(),
  bearerToken: z.string().min(1).optional(),
});

const stringArraySchema = z.array(z.string());

const connectionRowSchema = z.object({
  id: z.string(),
  environment_id: z.string(),
  connector_id: z.string(),
  kind: connectorKindSchema,
  display_name: z.string(),
  external_account_id: z.string(),
  external_account_label: z.string(),
  api_base_url: z.string(),
  scopes_json: z.string(),
  status: connectionStatusSchema,
  last_error: z.string().nullable(),
  mcp_server_url: z.string().nullable(),
  key_version: z.number().int().nullable(),
  wrapped_dek: z.string().nullable(),
  dek_iv: z.string().nullable(),
  dek_tag: z.string().nullable(),
  secret_ciphertext: z.string().nullable(),
  secret_iv: z.string().nullable(),
  secret_tag: z.string().nullable(),
  authorized_at: z.number().int().nullable(),
  created_at: z.number().int(),
  updated_at: z.number().int(),
});

const grantRowSchema = z.object({
  bot_id: z.string(),
  connection_id: z.string(),
  level: connectionGrantLevelSchema,
  own_write_auto: z.number().int(),
  updated_at: z.number().int(),
});

const mcpManifestRowSchema = z.object({
  connection_id: z.string(),
  server_url: z.string(),
  server_name: z.string(),
  manifest_hash: z.string(),
  tools_json: z.string(),
  has_drift: z.number().int(),
  approved_at: z.number().int(),
  approved_by: z.string(),
  last_checked_at: z.number().int(),
  updated_at: z.number().int(),
});

const oauthStateRowSchema = z.object({
  state: z.string(),
  environment_id: z.string(),
  connector_id: z.enum(["github", "linear", "sentry", "slack"]),
  bot_id: z.string().nullable(),
  code_verifier: z.string(),
  redirect_uri: z.string(),
  return_to: z.string(),
  api_base_url: z.string(),
  oauth_token_url: z.string(),
  client_id: z.string(),
  scopes_json: z.string(),
  grant_level: connectionGrantLevelSchema.nullable(),
  own_write_auto: z.number().int(),
  expires_at: z.number().int(),
  created_at: z.number().int(),
});

export interface OAuthStateRecord {
  readonly state: string;
  readonly environmentId: string;
  readonly connectorId: FirstPartyConnectorId;
  readonly botId?: string | undefined;
  readonly codeVerifier: string;
  readonly redirectUri: string;
  readonly returnTo: string;
  readonly apiBaseUrl: string;
  readonly oauthTokenUrl: string;
  readonly clientId: string;
  readonly scopes: readonly string[];
  readonly grantLevel?: ConnectionGrantLevel | undefined;
  readonly ownWriteAuto: boolean;
  readonly expiresAt: number;
  readonly createdAt: number;
}

export interface UpsertConnectionInput {
  readonly connectorId: string;
  readonly kind: ConnectorKind;
  readonly displayName: string;
  readonly externalAccountId: string;
  readonly externalAccountLabel: string;
  readonly apiBaseUrl: string;
  readonly scopes: readonly string[];
  readonly status: ConnectionStatus;
  readonly secret?: StoredConnectionSecret | undefined;
  readonly lastError?: string | undefined;
  readonly mcpServerUrl?: string | undefined;
  readonly now: number;
}

export interface SaveOAuthStateInput {
  readonly state: string;
  readonly connectorId: FirstPartyConnectorId;
  readonly botId?: string | undefined;
  readonly codeVerifier: string;
  readonly redirectUri: string;
  readonly returnTo: string;
  readonly apiBaseUrl: string;
  readonly oauthTokenUrl: string;
  readonly clientId: string;
  readonly scopes: readonly string[];
  readonly grantLevel?: ConnectionGrantLevel | undefined;
  readonly ownWriteAuto: boolean;
  readonly expiresAt: number;
  readonly now: number;
}

export interface ConnectorStoreOptions {
  readonly sqlite: SqliteStore;
  readonly vault: ConnectorVault;
  readonly environmentId: string;
}

/** Authoritative SQLite store for `conn_*` tables inside `bots.sqlite`. */
export interface ConnectorStore {
  readonly sqlite: SqliteStore;
  readonly environmentId: string;
  listConnections(tx?: SqliteExecutor): ConnectionView[];
  getConnection(connectionId: string, tx?: SqliteExecutor): ConnectionView | undefined;
  findConnectionByAccount(
    connectorId: string,
    externalAccountId: string,
    tx?: SqliteExecutor,
  ): ConnectionView | undefined;
  upsertConnection(
    input: UpsertConnectionInput,
    tx?: SqliteExecutor,
  ): { readonly connection: ConnectionView; readonly updatedExisting: boolean };
  getDecryptedSecret(connectionId: string, tx?: SqliteExecutor): StoredConnectionSecret | undefined;
  markReauthRequired(
    connectionId: string,
    reason: string,
    now: number,
    tx?: SqliteExecutor,
  ): ConnectionView | undefined;
  disconnectConnection(
    connectionId: string,
    now: number,
    tx?: SqliteExecutor,
  ): ConnectionView | undefined;
  deleteConnection(connectionId: string, tx?: SqliteExecutor): boolean;
  saveOAuthState(input: SaveOAuthStateInput, tx?: SqliteExecutor): void;
  consumeOAuthState(state: string, now: number, tx?: SqliteExecutor): OAuthStateRecord | undefined;
  setGrant(
    input: {
      readonly botId: string;
      readonly connectionId: string;
      readonly level: ConnectionGrantLevel;
      readonly ownWriteAuto: boolean;
      readonly now: number;
    },
    tx?: SqliteExecutor,
  ): ConnectionGrant;
  getGrant(botId: string, connectionId: string, tx?: SqliteExecutor): ConnectionGrant | undefined;
  listGrants(botId?: string, tx?: SqliteExecutor): ConnectionGrant[];
  exportBotGrants(botId: string, tx?: SqliteExecutor): BotMigrationGrantRecord[];
  saveMcpManifest(manifest: McpFrozenManifest, now: number, tx?: SqliteExecutor): void;
  getMcpManifest(connectionId: string, tx?: SqliteExecutor): McpFrozenManifest | undefined;
}

function buildAad(environmentId: string, connectionId: string, connectorId: string): string {
  return `sigo:conn:v1:${environmentId}:${connectionId}:${connectorId}`;
}

function decryptConnectionSecret(
  vault: ConnectorVault,
  row: z.infer<typeof connectionRowSchema>,
): StoredConnectionSecret | undefined {
  if (
    row.key_version === null ||
    row.wrapped_dek === null ||
    row.dek_iv === null ||
    row.dek_tag === null ||
    row.secret_ciphertext === null ||
    row.secret_iv === null ||
    row.secret_tag === null
  ) {
    return undefined;
  }
  const plaintext = vault.decrypt(
    {
      keyVersion: row.key_version,
      wrappedDek: row.wrapped_dek,
      dekIv: row.dek_iv,
      dekTag: row.dek_tag,
      secretCiphertext: row.secret_ciphertext,
      secretIv: row.secret_iv,
      secretTag: row.secret_tag,
    },
    buildAad(row.environment_id, row.id, row.connector_id),
  );
  return storedConnectionSecretSchema.parse(JSON.parse(plaintext));
}

/** Validate encrypted connector credentials in place, without creating or replacing a vault key. */
export function validateStoredConnectorVault(
  stateDirectory: string,
  databasePath: string,
  environmentId: string | undefined,
): void {
  try {
    const key = readVaultMasterKey(stateDirectory);
    if (!existsSync(databasePath)) return;
    // SQLite may need to recreate WAL sidecar files after the previous host closed the database.
    using database = new DatabaseSync(databasePath);
    database.exec("PRAGMA query_only = ON");
    if (
      !database
        .prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'conn_connections'")
        .get()
    )
      return;
    const rows = database
      .prepare(`SELECT * FROM conn_connections WHERE key_version IS NOT NULL
      OR wrapped_dek IS NOT NULL OR dek_iv IS NOT NULL OR dek_tag IS NOT NULL
      OR secret_ciphertext IS NOT NULL OR secret_iv IS NOT NULL OR secret_tag IS NOT NULL`)
      .iterate();
    let vault: ConnectorVault | undefined;
    for (const raw of rows) {
      if (!key || !environmentId)
        throw new Error("The connector vault key or Environment identity is missing.");
      vault ??= createConnectorVault(key);
      const row = connectionRowSchema.parse(raw);
      if (
        row.environment_id !== environmentId ||
        row.key_version !== 1 ||
        !decryptConnectionSecret(vault, row)
      )
        throw new Error("An encrypted connector record is incomplete.");
    }
  } catch {
    throw new Error("Connector vault adoption failed. Restore the existing vault and try again.");
  }
}

function parseManifestRow(raw: unknown): McpFrozenManifest {
  const row = mcpManifestRowSchema.parse(raw);
  const parsedTools: unknown = JSON.parse(row.tools_json);
  const tools = z.array(mcpFrozenToolSchema).parse(parsedTools);
  return {
    connectionId: row.connection_id,
    serverUrl: row.server_url,
    serverName: row.server_name,
    approvedAt: row.approved_at,
    approvedBy: row.approved_by,
    manifestHash: row.manifest_hash,
    lastCheckedAt: row.last_checked_at,
    hasDrift: row.has_drift === 1,
    tools,
  };
}

function toConnectionView(raw: unknown, manifest: McpFrozenManifest | undefined): ConnectionView {
  const row = connectionRowSchema.parse(raw);
  const scopes = stringArraySchema.parse(JSON.parse(row.scopes_json));
  return {
    id: row.id,
    environmentId: row.environment_id,
    connectorId: row.connector_id,
    kind: row.kind,
    displayName: row.display_name,
    externalAccountId: row.external_account_id,
    externalAccountLabel: row.external_account_label,
    apiBaseUrl: row.api_base_url,
    scopes,
    status: row.status,
    ...(row.last_error !== null && { lastError: row.last_error }),
    ...(row.authorized_at !== null && { authorizedAt: row.authorized_at }),
    updatedAt: row.updated_at,
    ...(row.mcp_server_url !== null && { mcpServerUrl: row.mcp_server_url }),
    ...(manifest !== undefined && { mcpManifest: manifest }),
  };
}

function toGrant(raw: unknown): ConnectionGrant {
  const row = grantRowSchema.parse(raw);
  return {
    botId: row.bot_id,
    connectionId: row.connection_id,
    level: row.level,
    ownWriteAuto: row.own_write_auto === 1,
    updatedAt: row.updated_at,
  };
}

/** Create the SQLite-backed `ConnectorStore` operating on `conn_*` tables inside `bots.sqlite`. */
export function createConnectorStore(options: ConnectorStoreOptions): ConnectorStore {
  const { sqlite, vault, environmentId } = options;

  function execOf(tx?: SqliteExecutor): SqliteExecutor {
    return tx ?? sqlite;
  }

  function getMcpManifest(
    connectionId: string,
    tx?: SqliteExecutor,
  ): McpFrozenManifest | undefined {
    const row = execOf(tx).get(
      "SELECT * FROM conn_mcp_manifests WHERE connection_id = ?",
      connectionId,
    );
    return row ? parseManifestRow(row) : undefined;
  }

  function getConnection(connectionId: string, tx?: SqliteExecutor): ConnectionView | undefined {
    const row = execOf(tx).get(
      "SELECT * FROM conn_connections WHERE id = ? AND environment_id = ?",
      connectionId,
      environmentId,
    );
    if (!row) return undefined;
    return toConnectionView(row, getMcpManifest(connectionId, tx));
  }

  function findConnectionByAccount(
    connectorId: string,
    externalAccountId: string,
    tx?: SqliteExecutor,
  ): ConnectionView | undefined {
    const row = execOf(tx).get(
      "SELECT * FROM conn_connections WHERE environment_id = ? AND connector_id = ? AND external_account_id = ?",
      environmentId,
      connectorId,
      externalAccountId,
    );
    if (!row) return undefined;
    const parsed = connectionRowSchema.parse(row);
    return toConnectionView(row, getMcpManifest(parsed.id, tx));
  }

  function listConnections(tx?: SqliteExecutor): ConnectionView[] {
    const rows = execOf(tx).all(
      "SELECT * FROM conn_connections WHERE environment_id = ? ORDER BY updated_at DESC, id ASC",
      environmentId,
    );
    const manifests = new Map<string, McpFrozenManifest>();
    const manifestRows = execOf(tx).all("SELECT * FROM conn_mcp_manifests");
    for (const raw of manifestRows) {
      const parsed = parseManifestRow(raw);
      manifests.set(parsed.connectionId, parsed);
    }
    return rows.map((raw) => {
      const row = connectionRowSchema.parse(raw);
      return toConnectionView(row, manifests.get(row.id));
    });
  }

  function encryptSecretFields(
    connectionId: string,
    connectorId: string,
    secret: StoredConnectionSecret | undefined,
  ): EncryptedSecretEnvelope | undefined {
    if (!secret) return undefined;
    const serialized = JSON.stringify(secret);
    return vault.encrypt(serialized, buildAad(environmentId, connectionId, connectorId));
  }

  function upsertConnection(
    input: UpsertConnectionInput,
    tx?: SqliteExecutor,
  ): { readonly connection: ConnectionView; readonly updatedExisting: boolean } {
    const exec = execOf(tx);
    const existingRow = exec.get(
      "SELECT * FROM conn_connections WHERE environment_id = ? AND connector_id = ? AND external_account_id = ?",
      environmentId,
      input.connectorId,
      input.externalAccountId,
    );

    if (existingRow) {
      const existing = connectionRowSchema.parse(existingRow);
      const envelope = encryptSecretFields(existing.id, input.connectorId, input.secret);
      const authorizedAt = input.status === "active" ? input.now : existing.authorized_at;
      exec.run(
        `UPDATE conn_connections
         SET display_name = ?,
             external_account_label = ?,
             api_base_url = ?,
             scopes_json = ?,
             status = ?,
             last_error = ?,
             mcp_server_url = ?,
             key_version = COALESCE(?, key_version),
             wrapped_dek = COALESCE(?, wrapped_dek),
             dek_iv = COALESCE(?, dek_iv),
             dek_tag = COALESCE(?, dek_tag),
             secret_ciphertext = COALESCE(?, secret_ciphertext),
             secret_iv = COALESCE(?, secret_iv),
             secret_tag = COALESCE(?, secret_tag),
             authorized_at = ?,
             updated_at = ?
         WHERE id = ?`,
        input.displayName,
        input.externalAccountLabel,
        input.apiBaseUrl,
        JSON.stringify(input.scopes),
        input.status,
        input.lastError ?? null,
        input.mcpServerUrl ?? existing.mcp_server_url,
        envelope?.keyVersion ?? null,
        envelope?.wrappedDek ?? null,
        envelope?.dekIv ?? null,
        envelope?.dekTag ?? null,
        envelope?.secretCiphertext ?? null,
        envelope?.secretIv ?? null,
        envelope?.secretTag ?? null,
        authorizedAt,
        input.now,
        existing.id,
      );
      const updated = getConnection(existing.id, exec);
      if (!updated) throw new Error(`Connection "${existing.id}" missing after update.`);
      return { connection: updated, updatedExisting: true };
    }

    const id = `conn_${randomBytes(6).toString("hex")}`;
    const envelope = encryptSecretFields(id, input.connectorId, input.secret);
    const authorizedAt = input.status === "active" ? input.now : null;
    exec.run(
      `INSERT INTO conn_connections (
        id, environment_id, connector_id, kind, display_name,
        external_account_id, external_account_label, api_base_url, scopes_json,
        status, last_error, mcp_server_url,
        key_version, wrapped_dek, dek_iv, dek_tag, secret_ciphertext, secret_iv, secret_tag,
        authorized_at, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id,
      environmentId,
      input.connectorId,
      input.kind,
      input.displayName,
      input.externalAccountId,
      input.externalAccountLabel,
      input.apiBaseUrl,
      JSON.stringify(input.scopes),
      input.status,
      input.lastError ?? null,
      input.mcpServerUrl ?? null,
      envelope?.keyVersion ?? null,
      envelope?.wrappedDek ?? null,
      envelope?.dekIv ?? null,
      envelope?.dekTag ?? null,
      envelope?.secretCiphertext ?? null,
      envelope?.secretIv ?? null,
      envelope?.secretTag ?? null,
      authorizedAt,
      input.now,
      input.now,
    );
    const created = getConnection(id, exec);
    if (!created) throw new Error(`Connection "${id}" missing after insert.`);
    return { connection: created, updatedExisting: false };
  }

  function getDecryptedSecret(
    connectionId: string,
    tx?: SqliteExecutor,
  ): StoredConnectionSecret | undefined {
    const raw = execOf(tx).get(
      "SELECT * FROM conn_connections WHERE id = ? AND environment_id = ?",
      connectionId,
      environmentId,
    );
    if (!raw) return undefined;
    const row = connectionRowSchema.parse(raw);
    return decryptConnectionSecret(vault, row);
  }

  function markReauthRequired(
    connectionId: string,
    reason: string,
    now: number,
    tx?: SqliteExecutor,
  ): ConnectionView | undefined {
    const exec = execOf(tx);
    const res = exec.run(
      "UPDATE conn_connections SET status = 'reauth_required', last_error = ?, updated_at = ? WHERE id = ? AND environment_id = ?",
      reason,
      now,
      connectionId,
      environmentId,
    );
    if (res.changes === 0) return undefined;
    return getConnection(connectionId, exec);
  }

  function disconnectConnection(
    connectionId: string,
    now: number,
    tx?: SqliteExecutor,
  ): ConnectionView | undefined {
    const exec = execOf(tx);
    const res = exec.run(
      `UPDATE conn_connections
       SET status = 'disconnected',
           last_error = NULL,
           key_version = NULL,
           wrapped_dek = NULL,
           dek_iv = NULL,
           dek_tag = NULL,
           secret_ciphertext = NULL,
           secret_iv = NULL,
           secret_tag = NULL,
           updated_at = ?
       WHERE id = ? AND environment_id = ?`,
      now,
      connectionId,
      environmentId,
    );
    if (res.changes === 0) return undefined;
    return getConnection(connectionId, exec);
  }

  function deleteConnection(connectionId: string, tx?: SqliteExecutor): boolean {
    const res = execOf(tx).run(
      "DELETE FROM conn_connections WHERE id = ? AND environment_id = ?",
      connectionId,
      environmentId,
    );
    return res.changes > 0;
  }

  function saveOAuthState(input: SaveOAuthStateInput, tx?: SqliteExecutor): void {
    const exec = execOf(tx);
    // Prune expired OAuth states on insert.
    exec.run("DELETE FROM conn_oauth_states WHERE expires_at <= ?", input.now);
    exec.run(
      `INSERT INTO conn_oauth_states (
        state, environment_id, connector_id, bot_id, code_verifier,
        redirect_uri, return_to, api_base_url, oauth_token_url, client_id,
        scopes_json, grant_level, own_write_auto, expires_at, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      input.state,
      environmentId,
      input.connectorId,
      input.botId ?? null,
      input.codeVerifier,
      input.redirectUri,
      input.returnTo,
      input.apiBaseUrl,
      input.oauthTokenUrl,
      input.clientId,
      JSON.stringify(input.scopes),
      input.grantLevel ?? null,
      input.ownWriteAuto ? 1 : 0,
      input.expiresAt,
      input.now,
    );
  }

  function consumeOAuthState(
    state: string,
    now: number,
    tx?: SqliteExecutor,
  ): OAuthStateRecord | undefined {
    const exec = execOf(tx);
    const raw = exec.get(
      "SELECT * FROM conn_oauth_states WHERE state = ? AND environment_id = ?",
      state,
      environmentId,
    );
    if (!raw) return undefined;
    const deleted = exec.run("DELETE FROM conn_oauth_states WHERE state = ?", state);
    if (deleted.changes === 0) return undefined;
    const row = oauthStateRowSchema.parse(raw);
    if (row.expires_at <= now) return undefined;
    return {
      state: row.state,
      environmentId: row.environment_id,
      connectorId: row.connector_id,
      ...(row.bot_id !== null && { botId: row.bot_id }),
      codeVerifier: row.code_verifier,
      redirectUri: row.redirect_uri,
      returnTo: row.return_to,
      apiBaseUrl: row.api_base_url,
      oauthTokenUrl: row.oauth_token_url,
      clientId: row.client_id,
      scopes: stringArraySchema.parse(JSON.parse(row.scopes_json)),
      ...(row.grant_level !== null && { grantLevel: row.grant_level }),
      ownWriteAuto: row.own_write_auto === 1,
      expiresAt: row.expires_at,
      createdAt: row.created_at,
    };
  }

  function setGrant(
    input: {
      readonly botId: string;
      readonly connectionId: string;
      readonly level: ConnectionGrantLevel;
      readonly ownWriteAuto: boolean;
      readonly now: number;
    },
    tx?: SqliteExecutor,
  ): ConnectionGrant {
    const exec = execOf(tx);
    exec.run(
      `INSERT INTO conn_grants (bot_id, connection_id, level, own_write_auto, updated_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (bot_id, connection_id) DO UPDATE SET
         level = excluded.level,
         own_write_auto = excluded.own_write_auto,
         updated_at = excluded.updated_at`,
      input.botId,
      input.connectionId,
      input.level,
      input.ownWriteAuto ? 1 : 0,
      input.now,
    );
    return {
      botId: input.botId,
      connectionId: input.connectionId,
      level: input.level,
      ownWriteAuto: input.ownWriteAuto,
      updatedAt: input.now,
    };
  }

  function getGrant(
    botId: string,
    connectionId: string,
    tx?: SqliteExecutor,
  ): ConnectionGrant | undefined {
    const row = execOf(tx).get(
      "SELECT * FROM conn_grants WHERE bot_id = ? AND connection_id = ?",
      botId,
      connectionId,
    );
    return row ? toGrant(row) : undefined;
  }

  function listGrants(botId?: string, tx?: SqliteExecutor): ConnectionGrant[] {
    const exec = execOf(tx);
    const rows = botId
      ? exec.all("SELECT * FROM conn_grants WHERE bot_id = ? ORDER BY connection_id ASC", botId)
      : exec.all("SELECT * FROM conn_grants ORDER BY bot_id ASC, connection_id ASC");
    return rows.map((raw) => toGrant(raw));
  }

  function exportBotGrants(botId: string, tx?: SqliteExecutor): BotMigrationGrantRecord[] {
    const grants = listGrants(botId, tx);
    const records: BotMigrationGrantRecord[] = [];
    for (const grant of grants) {
      const connection = getConnection(grant.connectionId, tx);
      if (!connection) continue;
      records.push({
        connectionId: connection.id,
        connectorId: connection.connectorId,
        kind: connection.kind,
        externalAccountId: connection.externalAccountId,
        externalAccountLabel: connection.externalAccountLabel,
        level: grant.level,
        ownWriteAuto: grant.ownWriteAuto,
      });
    }
    return records;
  }

  function saveMcpManifest(manifest: McpFrozenManifest, now: number, tx?: SqliteExecutor): void {
    execOf(tx).run(
      `INSERT INTO conn_mcp_manifests (
        connection_id, server_url, server_name, manifest_hash, tools_json,
        has_drift, approved_at, approved_by, last_checked_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (connection_id) DO UPDATE SET
        server_url = excluded.server_url,
        server_name = excluded.server_name,
        manifest_hash = excluded.manifest_hash,
        tools_json = excluded.tools_json,
        has_drift = excluded.has_drift,
        approved_at = excluded.approved_at,
        approved_by = excluded.approved_by,
        last_checked_at = excluded.last_checked_at,
        updated_at = excluded.updated_at`,
      manifest.connectionId,
      manifest.serverUrl,
      manifest.serverName,
      manifest.manifestHash,
      JSON.stringify(manifest.tools),
      manifest.hasDrift ? 1 : 0,
      manifest.approvedAt,
      manifest.approvedBy,
      manifest.lastCheckedAt,
      now,
    );
  }

  return {
    sqlite,
    environmentId,
    listConnections,
    getConnection,
    findConnectionByAccount,
    upsertConnection,
    getDecryptedSecret,
    markReauthRequired,
    disconnectConnection,
    deleteConnection,
    saveOAuthState,
    consumeOAuthState,
    setGrant,
    getGrant,
    listGrants,
    exportBotGrants,
    saveMcpManifest,
    getMcpManifest,
  };
}
