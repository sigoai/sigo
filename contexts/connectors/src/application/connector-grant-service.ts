import type { SqliteExecutor } from "@sigo/sqlite-store";

import {
  FIRST_PARTY_CONNECTOR_MANIFESTS,
  type BotMigrationGrantRecord,
  type ConnectionGrant,
  type ConnectionView,
  type DisconnectConnectorResponse,
  type ListConnectorsResponse,
  type SetConnectionGrantRequest,
  type SetConnectionGrantResponse,
} from "../contract.ts";
import { getConnectorManifest } from "../contract.ts";
import {
  ConnectorServiceError,
  type ImportBotGrantsResult,
  type ConnectorServiceOptions,
} from "./connector-service-types.ts";

export interface ConnectorGrantMethods {
  listConnectors(botId?: string): ListConnectorsResponse;
  getConnection(connectionId: string): ConnectionView | undefined;
  findBotConnectionForConnector(
    botId: string,
    connectorId: string,
  ):
    | { readonly connection: ConnectionView; readonly grant: ConnectionGrant | undefined }
    | undefined;
  disconnectConnection(connectionId: string): DisconnectConnectorResponse | undefined;
  setGrant(input: SetConnectionGrantRequest): SetConnectionGrantResponse;
  exportBotGrants(botId: string): BotMigrationGrantRecord[];
  importBotGrants(botId: string, grants: readonly BotMigrationGrantRecord[]): ImportBotGrantsResult;
}

export function createConnectorGrantMethods(
  options: ConnectorServiceOptions,
  clock: () => number,
): ConnectorGrantMethods {
  const { store } = options;

  function listConnectors(botId?: string): ListConnectorsResponse {
    return {
      environmentId: store.environmentId,
      catalog: FIRST_PARTY_CONNECTOR_MANIFESTS,
      connections: store.listConnections(),
      grants: store.listGrants(botId),
    };
  }

  function getConnection(connectionId: string): ConnectionView | undefined {
    return store.getConnection(connectionId);
  }

  function findBotConnectionForConnector(
    botId: string,
    connectorId: string,
  ):
    | { readonly connection: ConnectionView; readonly grant: ConnectionGrant | undefined }
    | undefined {
    const connections = store.listConnections().filter((conn) => conn.connectorId === connectorId);
    if (connections.length === 0) return undefined;

    // Prefer an active connection that already has a non-off grant for this Bot.
    for (const connection of connections) {
      const grant = store.getGrant(botId, connection.id);
      if (connection.status === "active" && grant && grant.level !== "off") {
        return { connection, grant };
      }
    }
    const fallback = connections.find((c) => c.status === "active") ?? connections[0];
    if (!fallback) return undefined;
    return { connection: fallback, grant: store.getGrant(botId, fallback.id) };
  }

  function disconnectConnection(connectionId: string): DisconnectConnectorResponse | undefined {
    const updated = store.disconnectConnection(connectionId, clock());
    return updated ? { connection: updated } : undefined;
  }

  function setGrant(
    input: SetConnectionGrantRequest,
    tx?: SqliteExecutor,
  ): SetConnectionGrantResponse {
    const existing = store.getConnection(input.connectionId, tx);
    if (!existing) {
      throw new ConnectorServiceError(
        "connection_not_found",
        `Connection "${input.connectionId}" not found.`,
      );
    }
    const previous = store.getGrant(input.botId, input.connectionId, tx);
    const grant = store.setGrant(
      {
        botId: input.botId,
        connectionId: input.connectionId,
        level: input.level,
        ownWriteAuto: input.ownWriteAuto ?? previous?.ownWriteAuto ?? true,
        now: clock(),
      },
      tx,
    );
    return { grant };
  }

  function exportBotGrants(botId: string): BotMigrationGrantRecord[] {
    return store.exportBotGrants(botId);
  }

  function importBotGrants(
    botId: string,
    grants: readonly BotMigrationGrantRecord[],
    externalTx?: SqliteExecutor,
  ): ImportBotGrantsResult {
    const now = clock();
    let importedCount = 0;
    let boundToExistingCount = 0;
    let pendingReauthCount = 0;

    const run = (tx: SqliteExecutor) => {
      for (const record of grants) {
        const existing = store.findConnectionByAccount(
          record.connectorId,
          record.externalAccountId,
          tx,
        );
        if (existing && existing.kind === record.kind && existing.status === "active") {
          store.setGrant(
            {
              botId,
              connectionId: existing.id,
              level: record.level,
              ownWriteAuto: record.ownWriteAuto,
              now,
            },
            tx,
          );
          importedCount += 1;
          boundToExistingCount += 1;
          continue;
        }

        // Never migrate tokens/credentials across environments: create or reuse a `reauth_required`
        // placeholder connection and bind a `disabled` grant until the owner re-authorizes here.
        const manifest =
          record.kind === "first_party" ? getConnectorManifest(record.connectorId) : undefined;
        const apiBaseUrl =
          record.kind === "mcp"
            ? record.externalAccountId
            : (manifest?.defaultApiBaseUrl ?? "https://api.invalid");
        const displayName =
          record.kind === "first_party" && manifest
            ? `${manifest.name} (${record.externalAccountLabel})`
            : record.externalAccountLabel || record.connectorId;
        const placeholder =
          existing && existing.kind === record.kind
            ? existing
            : store.upsertConnection(
                {
                  connectorId: record.connectorId,
                  kind: record.kind,
                  displayName,
                  externalAccountId: record.externalAccountId,
                  externalAccountLabel: record.externalAccountLabel,
                  apiBaseUrl,
                  ...(record.kind === "mcp" && { mcpServerUrl: record.externalAccountId }),
                  scopes: [],
                  status: "reauth_required",
                  lastError: "Re-authorize this service on this computer to resume access.",
                  now,
                },
                tx,
              ).connection;

        store.setGrant(
          {
            botId,
            connectionId: placeholder.id,
            level: "off",
            ownWriteAuto: record.ownWriteAuto,
            now,
          },
          tx,
        );
        importedCount += 1;
        pendingReauthCount += 1;
      }
    };

    if (externalTx) {
      run(externalTx);
    } else {
      store.sqlite.transaction(run);
    }

    return { importedCount, boundToExistingCount, pendingReauthCount };
  }

  return {
    listConnectors,
    getConnection,
    findBotConnectionForConnector,
    disconnectConnection,
    setGrant,
    exportBotGrants,
    importBotGrants,
  };
}
