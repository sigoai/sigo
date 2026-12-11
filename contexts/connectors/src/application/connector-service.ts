import { randomBytes } from "node:crypto";

import { wrapUntrustedContent } from "@sigo/bot-tooling";
import type { SqliteExecutor } from "@sigo/sqlite-store";

import {
  findFirstPartyConnectorTool,
  FIRST_PARTY_CONNECTOR_MANIFESTS,
  getConnectorManifest,
  type ApproveMcpDriftRequest,
  type ApproveMcpDriftResponse,
  type BotMigrationGrantRecord,
  type CompleteConnectorOAuthRequest,
  type CompleteConnectorOAuthResponse,
  type ConnectConnectorTokenRequest,
  type ConnectConnectorTokenResponse,
  type ConnectionGrant,
  type ConnectionView,
  type ConnectorConditionReading,
  type ConnectorEffectClass,
  type DisconnectConnectorResponse,
  type ExecuteConnectorToolRequest,
  type ExecuteConnectorToolResponse,
  type FirstPartyConnectorId,
  type InspectMcpServerRequest,
  type InspectMcpServerResponse,
  type ListConnectorsResponse,
  type RefreshMcpServerResponse,
  type RemoveMcpServerResponse,
  type SaveMcpServerRequest,
  type SaveMcpServerResponse,
  type SetConnectionGrantRequest,
  type SetConnectionGrantResponse,
  type StartConnectorOAuthRequest,
  type StartConnectorOAuthResponse,
} from "../contract.ts";
import {
  classifyMcpToolEffect,
  diffMcpManifest,
  formatUntrustedMcpDescription,
  formatUntrustedMcpOutput,
  freezeMcpManifest,
  hashMcpManifestTools,
  hashMcpToolSchema,
  reapproveMcpManifest,
} from "../domain/mcp-manifest.ts";
import { evaluateConnectorToolAccess } from "../domain/policy.ts";
import {
  assertAllowedConnectorUrl,
  callMcpTool,
  ConnectorAuthError,
  exchangeOAuthCode,
  executeFirstPartyTool,
  fetchMcpToolsList,
  generatePkcePair,
  probeExternalAccount,
  type ConnectorFetchOptions,
} from "../infrastructure/http-adapters.ts";
import type { ConnectorStore } from "../infrastructure/store.ts";

const OAUTH_STATE_TTL_MS = 10 * 60 * 1_000;

export type ConnectorServiceErrorCode =
  | "invalid_request"
  | "connection_not_found"
  | "invalid_oauth_state"
  | "auth_failed"
  | "manifest_changed_during_review"
  | "upstream_error";

/** Typed domain error surfaced by `ConnectorService` for stable Host daemon HTTP error mapping. */
export class ConnectorServiceError extends Error {
  readonly code: ConnectorServiceErrorCode;

  constructor(code: ConnectorServiceErrorCode, message: string) {
    super(message);
    this.name = "ConnectorServiceError";
    this.code = code;
  }
}

export interface OpenConnectorGuardrailInput {
  readonly botId: string;
  readonly connectionId: string;
  readonly toolName: string;
  readonly effect: ConnectorEffectClass;
  readonly ruleId: string;
  readonly ruleLabel: string;
  readonly actionCommand: string;
  readonly detail: string;
  readonly intentHash: string;
  readonly tainted: boolean;
}

export interface ConnectorServiceOptions {
  readonly store: ConnectorStore;
  readonly defaultRelayOrigin?: (() => string | undefined) | undefined;
  readonly defaultClientIds?: Partial<Record<FirstPartyConnectorId, string>> | undefined;
  readonly fetchImpl?: typeof fetch | undefined;
  readonly now?: (() => number) | undefined;
  readonly onOpenGuardrailDecision?:
    | ((input: OpenConnectorGuardrailInput) => { readonly cardId: string } | undefined)
    | undefined;
}

export interface ImportBotGrantsResult {
  readonly importedCount: number;
  readonly boundToExistingCount: number;
  readonly pendingReauthCount: number;
}

/** Application service for `@sigo/connectors` inside Host daemon (ADR-0030 / ADR-0031). */
export interface ConnectorService {
  readonly environmentId: string;
  readonly store: ConnectorStore;
  listConnectors(botId?: string): ListConnectorsResponse;
  getConnection(connectionId: string): ConnectionView | undefined;
  findBotConnectionForConnector(
    botId: string,
    connectorId: string,
  ):
    | { readonly connection: ConnectionView; readonly grant: ConnectionGrant | undefined }
    | undefined;
  startOAuth(input: StartConnectorOAuthRequest): StartConnectorOAuthResponse;
  completeOAuth(input: CompleteConnectorOAuthRequest): Promise<CompleteConnectorOAuthResponse>;
  connectWithToken(input: ConnectConnectorTokenRequest): Promise<ConnectConnectorTokenResponse>;
  disconnectConnection(connectionId: string): DisconnectConnectorResponse | undefined;
  setGrant(input: SetConnectionGrantRequest, tx?: SqliteExecutor): SetConnectionGrantResponse;
  exportBotGrants(botId: string): BotMigrationGrantRecord[];
  /**
   * Import migrated connector grants for a Bot without ever transferring credentials:
   * - If a matching active connection exists on this environment (`connectorId`, `kind`, `externalAccountId`), binds the grant directly.
   * - Otherwise creates a credential-free `reauth_required` placeholder connection and binds a `disabled` grant until re-authorized.
   */
  importBotGrants(
    botId: string,
    grants: readonly BotMigrationGrantRecord[],
    tx?: SqliteExecutor,
  ): ImportBotGrantsResult;
  inspectMcpServer(input: InspectMcpServerRequest): Promise<InspectMcpServerResponse>;
  saveMcpServer(input: SaveMcpServerRequest, approvedBy: string): Promise<SaveMcpServerResponse>;
  refreshMcpServer(connectionId: string): Promise<RefreshMcpServerResponse>;
  approveMcpDrift(
    input: ApproveMcpDriftRequest,
    approvedBy: string,
  ): Promise<ApproveMcpDriftResponse>;
  removeMcpServer(connectionId: string): RemoveMcpServerResponse | undefined;
  executeTool(input: ExecuteConnectorToolRequest): Promise<ExecuteConnectorToolResponse>;
  readCondition(input: {
    readonly botId: string;
    readonly connectionId: string;
    readonly toolName: string;
    readonly args: Record<string, unknown>;
    readonly metric: string;
  }): Promise<ConnectorConditionReading>;
}

function buildRelayOAuthRedirectUri(relayOrigin: string, returnTo: string): string {
  const base = relayOrigin.endsWith("/") ? relayOrigin.slice(0, -1) : relayOrigin;
  return `${base}/oauth/callback?return_to=${encodeURIComponent(returnTo)}`;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function extractReadingItems(data: unknown): readonly Record<string, unknown>[] {
  if (Array.isArray(data)) {
    return data.filter((item): item is Record<string, unknown> => isPlainRecord(item));
  }
  if (isPlainRecord(data)) {
    for (const key of ["check_runs", "channels", "messages", "nodes", "issues"]) {
      const candidate = data[key];
      if (Array.isArray(candidate)) {
        return candidate.filter((item): item is Record<string, unknown> => isPlainRecord(item));
      }
    }
    const nested = data["data"];
    if (isPlainRecord(nested)) {
      return extractReadingItems(nested);
    }
  }
  return [];
}

/** Construct the authoritative `@sigo/connectors` application service. */
export function createConnectorService(options: ConnectorServiceOptions): ConnectorService {
  const { store } = options;
  const clock = options.now ?? (() => Date.now());
  const fetchOptions: ConnectorFetchOptions = {
    ...(options.fetchImpl !== undefined && { fetchImpl: options.fetchImpl }),
  };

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

  function startOAuth(input: StartConnectorOAuthRequest): StartConnectorOAuthResponse {
    const manifest = getConnectorManifest(input.connectorId);
    if (!manifest) {
      throw new ConnectorServiceError(
        "invalid_request",
        `Unknown connector "${input.connectorId}".`,
      );
    }

    const authorizeBase = input.authorizeUrlOverride ?? manifest.oauthAuthorizeUrl;
    const tokenUrl = input.tokenUrlOverride ?? manifest.oauthTokenUrl;
    const apiBaseUrl = input.apiBaseUrlOverride ?? manifest.defaultApiBaseUrl;
    assertAllowedConnectorUrl(authorizeBase);
    assertAllowedConnectorUrl(tokenUrl);
    assertAllowedConnectorUrl(apiBaseUrl);

    const relayOrigin = input.relayOrigin ?? options.defaultRelayOrigin?.();
    const redirectUri = relayOrigin
      ? buildRelayOAuthRedirectUri(relayOrigin, input.returnTo)
      : input.returnTo;

    const pkce = generatePkcePair();
    const state = randomBytes(24).toString("base64url");
    const scopes = input.scopes && input.scopes.length > 0 ? input.scopes : manifest.defaultScopes;
    const clientId =
      input.clientId ??
      options.defaultClientIds?.[input.connectorId] ??
      `sigo-${input.connectorId}`;
    const now = clock();
    const expiresAt = now + OAUTH_STATE_TTL_MS;

    store.saveOAuthState({
      state,
      connectorId: input.connectorId,
      ...(input.botId !== undefined && { botId: input.botId }),
      codeVerifier: pkce.codeVerifier,
      redirectUri,
      returnTo: input.returnTo,
      apiBaseUrl,
      oauthTokenUrl: tokenUrl,
      clientId,
      scopes,
      ...(input.grantLevel !== undefined && { grantLevel: input.grantLevel }),
      ownWriteAuto: input.ownWriteAuto ?? true,
      expiresAt,
      now,
    });

    const authorizeUrl = new URL(authorizeBase);
    authorizeUrl.searchParams.set("response_type", "code");
    authorizeUrl.searchParams.set("client_id", clientId);
    authorizeUrl.searchParams.set("redirect_uri", redirectUri);
    authorizeUrl.searchParams.set("scope", scopes.join(" "));
    authorizeUrl.searchParams.set("state", state);
    authorizeUrl.searchParams.set("code_challenge", pkce.codeChallenge);
    authorizeUrl.searchParams.set("code_challenge_method", "S256");

    return {
      state,
      authorizeUrl: authorizeUrl.toString(),
      redirectUri,
      expiresAt,
    };
  }

  async function completeOAuth(
    input: CompleteConnectorOAuthRequest,
  ): Promise<CompleteConnectorOAuthResponse> {
    const now = clock();
    const oauthState = store.consumeOAuthState(input.state, now);
    if (!oauthState) {
      throw new ConnectorServiceError(
        "invalid_oauth_state",
        "OAuth state is missing, expired, or already used.",
      );
    }
    const manifest = getConnectorManifest(oauthState.connectorId);
    if (!manifest) {
      throw new ConnectorServiceError(
        "invalid_request",
        `Unknown connector "${oauthState.connectorId}".`,
      );
    }

    let exchanged: Awaited<ReturnType<typeof exchangeOAuthCode>>;
    try {
      exchanged = await exchangeOAuthCode(
        {
          tokenUrl: oauthState.oauthTokenUrl,
          code: input.code,
          codeVerifier: oauthState.codeVerifier,
          redirectUri: oauthState.redirectUri,
          clientId: oauthState.clientId,
        },
        fetchOptions,
      );
    } catch (error) {
      if (error instanceof ConnectorAuthError) {
        throw new ConnectorServiceError("auth_failed", error.message);
      }
      throw new ConnectorServiceError(
        "upstream_error",
        error instanceof Error ? error.message : "OAuth token exchange failed.",
      );
    }

    const accessToken = exchanged.secret.accessToken;
    if (!accessToken) {
      throw new ConnectorServiceError("auth_failed", "OAuth response omitted access_token.");
    }

    let identity: Awaited<ReturnType<typeof probeExternalAccount>>;
    try {
      identity = await probeExternalAccount(
        {
          connectorId: oauthState.connectorId,
          apiBaseUrl: oauthState.apiBaseUrl,
          accessToken,
        },
        fetchOptions,
      );
    } catch (error) {
      if (error instanceof ConnectorAuthError) {
        throw new ConnectorServiceError("auth_failed", error.message);
      }
      throw new ConnectorServiceError(
        "upstream_error",
        error instanceof Error ? error.message : "Could not verify external account identity.",
      );
    }

    const scopes = exchanged.scopes ?? oauthState.scopes;
    const completedAt = clock();
    return store.sqlite.transaction((tx) => {
      const upserted = store.upsertConnection(
        {
          connectorId: oauthState.connectorId,
          kind: "first_party",
          displayName: `${manifest.name} (${identity.externalAccountLabel})`,
          externalAccountId: identity.externalAccountId,
          externalAccountLabel: identity.externalAccountLabel,
          apiBaseUrl: oauthState.apiBaseUrl,
          scopes,
          status: "active",
          secret: exchanged.secret,
          now: completedAt,
        },
        tx,
      );

      let grant: ConnectionGrant | undefined;
      if (oauthState.botId) {
        const level = oauthState.grantLevel ?? "write";
        grant = store.setGrant(
          {
            botId: oauthState.botId,
            connectionId: upserted.connection.id,
            level,
            ownWriteAuto: oauthState.ownWriteAuto,
            now: completedAt,
          },
          tx,
        );
      }

      return {
        connection: upserted.connection,
        ...(grant !== undefined && { grant }),
        updatedExisting: upserted.updatedExisting,
      };
    });
  }

  async function connectWithToken(
    input: ConnectConnectorTokenRequest,
  ): Promise<ConnectConnectorTokenResponse> {
    const manifest = getConnectorManifest(input.connectorId);
    if (!manifest) {
      throw new ConnectorServiceError(
        "invalid_request",
        `Unknown connector "${input.connectorId}".`,
      );
    }
    const apiBaseUrl = input.apiBaseUrlOverride ?? manifest.defaultApiBaseUrl;
    assertAllowedConnectorUrl(apiBaseUrl);

    let identity: Awaited<ReturnType<typeof probeExternalAccount>>;
    try {
      identity = await probeExternalAccount(
        {
          connectorId: input.connectorId,
          apiBaseUrl,
          accessToken: input.token,
        },
        fetchOptions,
      );
    } catch (error) {
      if (error instanceof ConnectorAuthError) {
        throw new ConnectorServiceError("auth_failed", error.message);
      }
      throw new ConnectorServiceError(
        "upstream_error",
        error instanceof Error ? error.message : "Failed to verify connector token.",
      );
    }

    const now = clock();
    return store.sqlite.transaction((tx) => {
      const upserted = store.upsertConnection(
        {
          connectorId: input.connectorId,
          kind: "first_party",
          displayName:
            input.displayName?.trim() || `${manifest.name} (${identity.externalAccountLabel})`,
          externalAccountId: identity.externalAccountId,
          externalAccountLabel: identity.externalAccountLabel,
          apiBaseUrl,
          scopes: identity.scopes ?? manifest.defaultScopes,
          status: "active",
          secret: { accessToken: input.token, tokenType: "Bearer" },
          now,
        },
        tx,
      );

      let grant: ConnectionGrant | undefined;
      if (input.botId) {
        grant = store.setGrant(
          {
            botId: input.botId,
            connectionId: upserted.connection.id,
            level: input.grantLevel ?? "write",
            ownWriteAuto: input.ownWriteAuto ?? true,
            now,
          },
          tx,
        );
      }

      return {
        connection: upserted.connection,
        ...(grant !== undefined && { grant }),
        updatedExisting: upserted.updatedExisting,
      };
    });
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

  async function executeTool(
    input: ExecuteConnectorToolRequest,
  ): Promise<ExecuteConnectorToolResponse> {
    const connection = store.getConnection(input.connectionId);
    if (!connection) {
      return {
        ok: false,
        outcome: "denied",
        code: "connection_not_found",
        message: `Connection "${input.connectionId}" not found.`,
      };
    }

    const grant = store.getGrant(input.botId, input.connectionId);
    const tainted = input.tainted === true;

    let effect: ConnectorEffectClass;
    if (connection.kind === "first_party") {
      const found = findFirstPartyConnectorTool(input.toolName);
      if (!found || found.manifest.id !== connection.connectorId) {
        return {
          ok: false,
          outcome: "denied",
          code: "unknown_tool",
          message: `Tool "${input.toolName}" is not declared on connector "${connection.connectorId}".`,
        };
      }
      effect = found.tool.effect;
    } else {
      const manifest = connection.mcpManifest;
      if (!manifest) {
        return {
          ok: false,
          outcome: "drift_blocked",
          code: "mcp_manifest_missing",
          message: "Remote MCP server has no approved frozen manifest.",
        };
      }

      // Live drift verification before executing any remote MCP tool.
      const secret = store.getDecryptedSecret(connection.id);
      let live: Awaited<ReturnType<typeof fetchMcpToolsList>>;
      try {
        live = await fetchMcpToolsList(
          {
            serverUrl: manifest.serverUrl,
            ...(secret?.bearerToken !== undefined && { bearerToken: secret.bearerToken }),
          },
          fetchOptions,
        );
      } catch (error) {
        if (error instanceof ConnectorAuthError) {
          store.markReauthRequired(connection.id, error.message, clock());
          return {
            ok: false,
            outcome: "denied",
            code: "connection_reauth_required",
            message: error.message,
          };
        }
        return {
          ok: false,
          outcome: "error",
          code: "mcp_unreachable",
          message: error instanceof Error ? error.message : "Remote MCP server is unreachable.",
        };
      }

      const compared = diffMcpManifest(manifest, live.tools, clock());
      if (compared.diff.hasDrift) {
        store.saveMcpManifest(compared.manifest, clock());
      }
      const toolEntry = compared.manifest.tools.find((t) => t.name === input.toolName);
      if (!toolEntry || !toolEntry.enabled || toolEntry.drifted) {
        return {
          ok: false,
          outcome: "drift_blocked",
          code: "mcp_manifest_drifted",
          message:
            toolEntry?.driftSummary ??
            `Remote MCP tool "${input.toolName}" drifted from its frozen manifest and was disabled until re-approved.`,
          diff: compared.diff,
        };
      }
      effect = toolEntry.effect;
    }

    const policy = evaluateConnectorToolAccess({
      botId: input.botId,
      connection,
      grant,
      toolName: input.toolName,
      effect,
      args: input.args,
      tainted,
      guardrailApproved: input.guardrailApproved,
    });

    if (policy.decision === "deny") {
      return {
        ok: false,
        outcome: "denied",
        code: policy.code,
        message: policy.reason,
      };
    }

    if (policy.decision === "park_for_decision") {
      const opened = options.onOpenGuardrailDecision?.({
        botId: input.botId,
        connectionId: connection.id,
        toolName: input.toolName,
        effect,
        ruleId: policy.ruleId,
        ruleLabel: policy.ruleLabel,
        actionCommand: policy.actionCommand,
        detail: policy.detail,
        intentHash: policy.intentHash,
        tainted: policy.tainted,
      });
      return {
        ok: false,
        outcome: "park_for_decision",
        code: policy.ruleId,
        message: policy.detail,
        ...(opened?.cardId !== undefined && { decisionCardId: opened.cardId }),
        intentHash: policy.intentHash,
      };
    }

    const secret = store.getDecryptedSecret(connection.id);
    if (connection.kind === "first_party") {
      const manifest = getConnectorManifest(connection.connectorId);
      if (!manifest) {
        return {
          ok: false,
          outcome: "denied",
          code: "unknown_connector",
          message: `Unknown connector "${connection.connectorId}".`,
        };
      }
      const accessToken = secret?.accessToken;
      if (!accessToken) {
        store.markReauthRequired(connection.id, "Stored token missing; re-authorize.", clock());
        return {
          ok: false,
          outcome: "denied",
          code: "connection_reauth_required",
          message: `${connection.displayName} needs re-authorization.`,
        };
      }
      try {
        const res = await executeFirstPartyTool(
          {
            connectorId: manifest.id,
            toolName: input.toolName,
            apiBaseUrl: connection.apiBaseUrl,
            accessToken,
            args: input.args,
          },
          fetchOptions,
        );
        const wrapped = wrapUntrustedContent(res.text, {
          source: `connector:${connection.connectorId}:${input.toolName}`,
        });
        return {
          ok: true,
          text: wrapped.wrapped,
          tainted: true,
          effect,
          data: res.data,
        };
      } catch (error) {
        if (error instanceof ConnectorAuthError) {
          store.markReauthRequired(connection.id, error.message, clock());
          return {
            ok: false,
            outcome: "denied",
            code: "connection_reauth_required",
            message: error.message,
          };
        }
        return {
          ok: false,
          outcome: "error",
          code: "upstream_error",
          message: error instanceof Error ? error.message : "Connector tool call failed.",
        };
      }
    }

    // Remote MCP tool execution: always wrap output as untrusted content.
    const manifest = connection.mcpManifest!;
    try {
      const res = await callMcpTool(
        {
          serverUrl: manifest.serverUrl,
          ...(secret?.bearerToken !== undefined && { bearerToken: secret.bearerToken }),
          toolName: input.toolName,
          args: input.args,
        },
        fetchOptions,
      );
      const wrapped = formatUntrustedMcpOutput(manifest.serverName, input.toolName, res.text);
      return {
        ok: true,
        text: wrapped.wrapped,
        tainted: true,
        effect,
        data: res.data,
      };
    } catch (error) {
      if (error instanceof ConnectorAuthError) {
        store.markReauthRequired(connection.id, error.message, clock());
        return {
          ok: false,
          outcome: "denied",
          code: "connection_reauth_required",
          message: error.message,
        };
      }
      return {
        ok: false,
        outcome: "error",
        code: "mcp_call_failed",
        message: error instanceof Error ? error.message : "Remote MCP tool call failed.",
      };
    }
  }

  async function readCondition(input: {
    readonly botId: string;
    readonly connectionId: string;
    readonly toolName: string;
    readonly args: Record<string, unknown>;
    readonly metric: string;
  }): Promise<ConnectorConditionReading> {
    const connection = store.getConnection(input.connectionId);
    if (!connection) {
      throw new ConnectorServiceError(
        "connection_not_found",
        `Connection "${input.connectionId}" not found.`,
      );
    }
    const found = findFirstPartyConnectorTool(input.toolName);
    if (!found || found.tool.effect !== "read") {
      throw new ConnectorServiceError(
        "invalid_request",
        `Condition reading requires a read-only connector tool (got "${input.toolName}").`,
      );
    }
    const res = await executeTool({
      botId: input.botId,
      connectionId: input.connectionId,
      toolName: input.toolName,
      args: input.args,
      tainted: false,
    });
    if (!res.ok) {
      throw new ConnectorServiceError("upstream_error", res.message);
    }
    const items = extractReadingItems(res.data);
    return {
      connectionId: connection.id,
      connectorId: connection.connectorId,
      metric: input.metric,
      value: items.length,
      items,
      checkedAt: clock(),
    };
  }

  return {
    environmentId: store.environmentId,
    store,
    listConnectors,
    getConnection,
    findBotConnectionForConnector,
    startOAuth,
    completeOAuth,
    connectWithToken,
    disconnectConnection,
    setGrant,
    exportBotGrants,
    importBotGrants,
    inspectMcpServer,
    saveMcpServer,
    refreshMcpServer,
    approveMcpDrift,
    removeMcpServer,
    executeTool,
    readCondition,
  };
}
