import type { SqliteExecutor, SqliteStore } from "@sigo/sqlite-store";

import type {
  BotMigrationGrantRecord,
  ConnectionGrant,
  ConnectionGrantLevel,
  McpFrozenManifest,
} from "../contract.ts";
import { toGrant } from "./connector-store-helpers.ts";

export interface GrantMethods {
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
}

export function createGrantMethods(
  sqlite: SqliteStore,
  getConnection: (
    connectionId: string,
    tx?: SqliteExecutor,
  ) => import("../contract.ts").ConnectionView | undefined,
): GrantMethods {
  function execOf(tx?: SqliteExecutor): SqliteExecutor {
    return tx ?? sqlite;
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
    setGrant,
    getGrant,
    listGrants,
    exportBotGrants,
    saveMcpManifest,
  };
}
