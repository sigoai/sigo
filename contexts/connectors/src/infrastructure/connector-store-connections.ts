import { randomBytes } from "node:crypto";

import type { SqliteExecutor, SqliteStore } from "@sigo/sqlite-store";

import type { ConnectionView, McpFrozenManifest } from "../contract.ts";
import {
  UNREADABLE_CREDENTIAL,
  buildAad,
  decryptConnectionSecret,
  parseManifestRow,
  toConnectionView,
} from "./connector-store-helpers.ts";
import { connectionRowSchema } from "./connector-store-rows.ts";
import type { StoredConnectionSecret, UpsertConnectionInput } from "./connector-store-types.ts";
import type { ConnectorVault, EncryptedSecretEnvelope } from "./vault.ts";

export interface ConnectionMethods {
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
  quarantineUnreadableConnections(now: number): number;
  disconnectConnection(
    connectionId: string,
    now: number,
    tx?: SqliteExecutor,
  ): ConnectionView | undefined;
  deleteConnection(connectionId: string, tx?: SqliteExecutor): boolean;
  getMcpManifest(connectionId: string, tx?: SqliteExecutor): McpFrozenManifest | undefined;
}

export function createConnectionMethods(options: {
  readonly sqlite: SqliteStore;
  readonly vault: ConnectorVault;
  readonly environmentId: string;
}): ConnectionMethods {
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

  function quarantineUnreadableConnections(now: number): number {
    const rows = sqlite.all(
      `SELECT * FROM conn_connections WHERE environment_id = ? AND status != 'reauth_required'
      AND (key_version IS NOT NULL OR wrapped_dek IS NOT NULL OR dek_iv IS NOT NULL
      OR dek_tag IS NOT NULL OR secret_ciphertext IS NOT NULL OR secret_iv IS NOT NULL
      OR secret_tag IS NOT NULL)`,
      environmentId,
    );
    let marked = 0;
    for (const raw of rows) {
      const row = connectionRowSchema.parse(raw);
      let readable: boolean;
      try {
        readable = decryptConnectionSecret(vault, row) !== undefined;
      } catch {
        // The vault rejects the record; the reason stays generic so no key material is reported.
        readable = false;
      }
      if (readable) continue;
      markReauthRequired(row.id, UNREADABLE_CREDENTIAL, now);
      marked++;
    }
    return marked;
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

  return {
    listConnections,
    getConnection,
    findConnectionByAccount,
    upsertConnection,
    getDecryptedSecret,
    markReauthRequired,
    quarantineUnreadableConnections,
    disconnectConnection,
    deleteConnection,
    getMcpManifest,
  };
}
