import {
  type ApproveMcpDriftRequest,
  type ApproveMcpDriftResponse,
  type InspectMcpServerRequest,
  type InspectMcpServerResponse,
  type RefreshMcpServerResponse,
  type RemoveMcpServerResponse,
  type SaveMcpServerRequest,
  type ConnectionGrant,
  type SaveMcpServerResponse,
} from "../contract.ts";
import {
  classifyMcpToolEffect,
  formatUntrustedMcpDescription,
  diffMcpManifest,
  freezeMcpManifest,
  hashMcpManifestTools,
  hashMcpToolSchema,
  reapproveMcpManifest,
} from "../domain/mcp-manifest.ts";
import {
  assertAllowedConnectorUrl,
  ConnectorAuthError,
  fetchMcpToolsList,
  type ConnectorFetchOptions,
} from "../infrastructure/http-adapters.ts";
import { ConnectorServiceError, type ConnectorServiceOptions } from "./connector-service-types.ts";

export interface ConnectorMcpMethods {
  inspectMcpServer(input: InspectMcpServerRequest): Promise<InspectMcpServerResponse>;
  saveMcpServer(input: SaveMcpServerRequest, approvedBy: string): Promise<SaveMcpServerResponse>;
  refreshMcpServer(connectionId: string): Promise<RefreshMcpServerResponse>;
  approveMcpDrift(
    input: ApproveMcpDriftRequest,
    approvedBy: string,
  ): Promise<ApproveMcpDriftResponse>;
  removeMcpServer(connectionId: string): RemoveMcpServerResponse | undefined;
}

export function createConnectorMcpMethods(
  options: ConnectorServiceOptions,
  clock: () => number,
  fetchOptions: ConnectorFetchOptions,
): ConnectorMcpMethods {
  const { store } = options;

  async function inspectMcpServer(
    input: InspectMcpServerRequest,
  ): Promise<InspectMcpServerResponse> {
    assertAllowedConnectorUrl(input.serverUrl);
    let live: Awaited<ReturnType<typeof fetchMcpToolsList>>;
    try {
      live = await fetchMcpToolsList(
        {
          serverUrl: input.serverUrl,
          ...(input.bearerToken !== undefined && { bearerToken: input.bearerToken }),
        },
        fetchOptions,
      );
    } catch (error) {
      if (error instanceof ConnectorAuthError) {
        throw new ConnectorServiceError("auth_failed", error.message);
      }
      throw new ConnectorServiceError(
        "upstream_error",
        error instanceof Error ? error.message : "Could not inspect remote MCP server.",
      );
    }

    const tools = [...live.tools]
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((tool) => {
        const schemaHash = hashMcpToolSchema(tool.inputSchema);
        const wrapped = formatUntrustedMcpDescription(live.serverName, tool.name, tool.description);
        return {
          name: tool.name,
          description: tool.description,
          wrappedDescription: wrapped.wrapped,
          inputSchema: tool.inputSchema,
          schemaHash,
          effect: classifyMcpToolEffect(tool),
        };
      });

    return {
      serverUrl: input.serverUrl,
      serverName: live.serverName,
      manifestHash: hashMcpManifestTools(tools),
      tools,
    };
  }

  async function saveMcpServer(
    input: SaveMcpServerRequest,
    approvedBy: string,
  ): Promise<SaveMcpServerResponse> {
    assertAllowedConnectorUrl(input.serverUrl);
    let live: Awaited<ReturnType<typeof fetchMcpToolsList>>;
    try {
      live = await fetchMcpToolsList(
        {
          serverUrl: input.serverUrl,
          ...(input.bearerToken !== undefined && { bearerToken: input.bearerToken }),
        },
        fetchOptions,
      );
    } catch (error) {
      if (error instanceof ConnectorAuthError) {
        throw new ConnectorServiceError("auth_failed", error.message);
      }
      throw new ConnectorServiceError(
        "upstream_error",
        error instanceof Error ? error.message : "Could not reach remote MCP server.",
      );
    }

    const computedHash = hashMcpManifestTools(
      live.tools.map((t) => ({
        name: t.name,
        description: t.description,
        schemaHash: hashMcpToolSchema(t.inputSchema),
      })),
    );
    if (computedHash !== input.expectedManifestHash) {
      throw new ConnectorServiceError(
        "manifest_changed_during_review",
        "Remote MCP tool manifest changed while under review. Please inspect again.",
      );
    }

    const now = clock();
    const normalizedUrl = new URL(input.serverUrl).toString();
    return store.sqlite.transaction((tx) => {
      const upserted = store.upsertConnection(
        {
          connectorId: "mcp",
          kind: "mcp",
          displayName: input.serverName,
          externalAccountId: normalizedUrl,
          externalAccountLabel: normalizedUrl,
          apiBaseUrl: normalizedUrl,
          mcpServerUrl: normalizedUrl,
          scopes: [],
          status: "active",
          ...(input.bearerToken !== undefined && { secret: { bearerToken: input.bearerToken } }),
          now,
        },
        tx,
      );

      const manifest = freezeMcpManifest({
        connectionId: upserted.connection.id,
        serverUrl: normalizedUrl,
        serverName: input.serverName,
        liveTools: live.tools,
        approvedBy,
        now,
      });
      store.saveMcpManifest(manifest, now, tx);

      let grant: ConnectionGrant | undefined;
      if (input.botId) {
        grant = store.setGrant(
          {
            botId: input.botId,
            connectionId: upserted.connection.id,
            level: input.grantLevel ?? "read",
            ownWriteAuto: input.ownWriteAuto ?? false,
            now,
          },
          tx,
        );
      }

      const connection = store.getConnection(upserted.connection.id, tx);
      if (!connection) throw new Error("MCP connection missing after save.");
      return {
        connection,
        manifest,
        ...(grant !== undefined && { grant }),
      };
    });
  }

  async function refreshMcpServer(connectionId: string): Promise<RefreshMcpServerResponse> {
    const connection = store.getConnection(connectionId);
    if (!connection || connection.kind !== "mcp" || !connection.mcpManifest) {
      throw new ConnectorServiceError(
        "connection_not_found",
        `Remote MCP connection "${connectionId}" not found.`,
      );
    }

    const secret = store.getDecryptedSecret(connectionId);
    let live: Awaited<ReturnType<typeof fetchMcpToolsList>>;
    try {
      live = await fetchMcpToolsList(
        {
          serverUrl: connection.mcpManifest.serverUrl,
          ...(secret?.bearerToken !== undefined && { bearerToken: secret.bearerToken }),
        },
        fetchOptions,
      );
    } catch (error) {
      if (error instanceof ConnectorAuthError) {
        store.markReauthRequired(connectionId, error.message, clock());
        throw new ConnectorServiceError("auth_failed", error.message);
      }
      throw new ConnectorServiceError(
        "upstream_error",
        error instanceof Error ? error.message : "Could not refresh remote MCP server.",
      );
    }

    const now = clock();
    const compared = diffMcpManifest(connection.mcpManifest, live.tools, now);
    store.saveMcpManifest(compared.manifest, now);
    const updated = store.getConnection(connectionId);
    if (!updated) throw new Error("MCP connection missing after refresh.");
    return {
      connection: updated,
      manifest: compared.manifest,
      diff: compared.diff,
    };
  }

  async function approveMcpDrift(
    input: ApproveMcpDriftRequest,
    approvedBy: string,
  ): Promise<ApproveMcpDriftResponse> {
    const connection = store.getConnection(input.connectionId);
    if (!connection || connection.kind !== "mcp" || !connection.mcpManifest) {
      throw new ConnectorServiceError(
        "connection_not_found",
        `Remote MCP connection "${input.connectionId}" not found.`,
      );
    }

    const secret = store.getDecryptedSecret(input.connectionId);
    const live = await fetchMcpToolsList(
      {
        serverUrl: connection.mcpManifest.serverUrl,
        ...(secret?.bearerToken !== undefined && { bearerToken: secret.bearerToken }),
      },
      fetchOptions,
    );

    const liveHash = hashMcpManifestTools(
      live.tools.map((t) => ({
        name: t.name,
        description: t.description,
        schemaHash: hashMcpToolSchema(t.inputSchema),
      })),
    );
    if (input.expectedManifestHash && input.expectedManifestHash !== liveHash) {
      throw new ConnectorServiceError(
        "manifest_changed_during_review",
        "Remote MCP tool manifest changed again while under review.",
      );
    }

    const now = clock();
    const reapproved = reapproveMcpManifest(connection.mcpManifest, live.tools, approvedBy, now);
    store.saveMcpManifest(reapproved, now);
    const updated = store.getConnection(input.connectionId);
    if (!updated) throw new Error("MCP connection missing after re-approval.");
    return {
      connection: updated,
      manifest: reapproved,
    };
  }

  function removeMcpServer(connectionId: string): RemoveMcpServerResponse | undefined {
    const existing = store.getConnection(connectionId);
    if (!existing || existing.kind !== "mcp") return undefined;
    const deleted = store.deleteConnection(connectionId);
    return deleted ? { removed: true, connectionId } : undefined;
  }

  return { inspectMcpServer, saveMcpServer, refreshMcpServer, approveMcpDrift, removeMcpServer };
}
