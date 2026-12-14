import { z } from "zod";

import {
  mcpFrozenToolSchema,
  type ConnectionGrant,
  type ConnectionView,
  type McpFrozenManifest,
} from "../contract.ts";
import {
  connectionRowSchema,
  grantRowSchema,
  mcpManifestRowSchema,
  storedSecretSchema,
  stringArraySchema,
  type ConnectionRow,
} from "./connector-store-rows.ts";
import { type StoredConnectionSecret } from "./connector-store-types.ts";
import type { ConnectorVault } from "./vault.ts";

export const UNREADABLE_CREDENTIAL: string =
  "The stored credential could not be read. Reconnect to continue.";

export function buildAad(environmentId: string, connectionId: string, connectorId: string): string {
  return `sigo:conn:v1:${environmentId}:${connectionId}:${connectorId}`;
}

export function decryptConnectionSecret(
  vault: ConnectorVault,
  row: ConnectionRow,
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
  return storedSecretSchema.parse(JSON.parse(plaintext));
}

export function parseManifestRow(raw: unknown): McpFrozenManifest {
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

export function toConnectionView(
  raw: unknown,
  manifest: McpFrozenManifest | undefined,
): ConnectionView {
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

export function toGrant(raw: unknown): ConnectionGrant {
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
