import {
  approveMcpDriftResponseSchema,
  completeConnectorOAuthResponseSchema,
  connectConnectorTokenResponseSchema,
  CONNECTOR_API_PATHS,
  disconnectConnectorResponseSchema,
  executeConnectorToolResponseSchema,
  inspectMcpServerResponseSchema,
  listConnectorsResponseSchema,
  refreshMcpServerResponseSchema,
  removeMcpServerResponseSchema,
  saveMcpServerResponseSchema,
  setConnectionGrantResponseSchema,
  startConnectorOAuthResponseSchema,
  type ApproveMcpDriftRequest,
  type ApproveMcpDriftResponse,
  type CompleteConnectorOAuthRequest,
  type CompleteConnectorOAuthResponse,
  type ConnectConnectorTokenRequest,
  type ConnectConnectorTokenResponse,
  type DisconnectConnectorRequest,
  type DisconnectConnectorResponse,
  type ExecuteConnectorToolRequest,
  type ExecuteConnectorToolResponse,
  type InspectMcpServerRequest,
  type InspectMcpServerResponse,
  type ListConnectorsRequest,
  type ListConnectorsResponse,
  type RefreshMcpServerRequest,
  type RefreshMcpServerResponse,
  type RemoveMcpServerRequest,
  type RemoveMcpServerResponse,
  type SaveMcpServerRequest,
  type SaveMcpServerResponse,
  type SetConnectionGrantRequest,
  type SetConnectionGrantResponse,
  type StartConnectorOAuthRequest,
  type StartConnectorOAuthResponse,
} from "./contract.ts";

export * from "./contract.ts";

/** Transport port implemented by Web, Desktop, and Mobile shells for Host daemon Connector APIs. */
export interface ConnectorApiTransport {
  postJson(path: string, body: Record<string, unknown>, signal?: AbortSignal): Promise<unknown>;
}

/** Parsed OAuth callback parameters delivered in the URL fragment by Relay's stateless `/oauth/callback`. */
export interface OAuthCallbackFragment {
  readonly code?: string | undefined;
  readonly state?: string | undefined;
  readonly error?: string | undefined;
  readonly errorDescription?: string | undefined;
}

/** Parse `#code=...&state=...` or `#error=...` from a client OAuth return URL fragment. */
export function parseOAuthCallbackFragment(rawHash: string): OAuthCallbackFragment | undefined {
  const cleaned = rawHash.startsWith("#") ? rawHash.slice(1) : rawHash;
  if (!cleaned) return undefined;
  const params = new URLSearchParams(cleaned);
  const code = params.get("code") ?? undefined;
  const state = params.get("state") ?? undefined;
  const error = params.get("error") ?? undefined;
  const errorDescription = params.get("error_description") ?? undefined;
  if (!code && !error) return undefined;
  return {
    ...(code !== undefined && { code }),
    ...(state !== undefined && { state }),
    ...(error !== undefined && { error }),
    ...(errorDescription !== undefined && { errorDescription }),
  };
}

export async function listConnectors(
  transport: ConnectorApiTransport,
  input: ListConnectorsRequest = {},
  signal?: AbortSignal,
): Promise<ListConnectorsResponse> {
  const json = await transport.postJson(
    CONNECTOR_API_PATHS.list,
    { ...(input.botId !== undefined && { botId: input.botId }) },
    signal,
  );
  return listConnectorsResponseSchema.parse(json);
}

export async function startConnectorOAuth(
  transport: ConnectorApiTransport,
  input: StartConnectorOAuthRequest,
  signal?: AbortSignal,
): Promise<StartConnectorOAuthResponse> {
  const json = await transport.postJson(CONNECTOR_API_PATHS.oauthStart, { ...input }, signal);
  return startConnectorOAuthResponseSchema.parse(json);
}

export async function completeConnectorOAuth(
  transport: ConnectorApiTransport,
  input: CompleteConnectorOAuthRequest,
  signal?: AbortSignal,
): Promise<CompleteConnectorOAuthResponse> {
  const json = await transport.postJson(CONNECTOR_API_PATHS.oauthComplete, { ...input }, signal);
  return completeConnectorOAuthResponseSchema.parse(json);
}

export async function connectConnectorToken(
  transport: ConnectorApiTransport,
  input: ConnectConnectorTokenRequest,
  signal?: AbortSignal,
): Promise<ConnectConnectorTokenResponse> {
  const json = await transport.postJson(CONNECTOR_API_PATHS.tokenConnect, { ...input }, signal);
  return connectConnectorTokenResponseSchema.parse(json);
}

export async function disconnectConnector(
  transport: ConnectorApiTransport,
  input: DisconnectConnectorRequest,
  signal?: AbortSignal,
): Promise<DisconnectConnectorResponse> {
  const json = await transport.postJson(CONNECTOR_API_PATHS.disconnect, { ...input }, signal);
  return disconnectConnectorResponseSchema.parse(json);
}

export async function setConnectionGrant(
  transport: ConnectorApiTransport,
  input: SetConnectionGrantRequest,
  signal?: AbortSignal,
): Promise<SetConnectionGrantResponse> {
  const json = await transport.postJson(CONNECTOR_API_PATHS.setGrant, { ...input }, signal);
  return setConnectionGrantResponseSchema.parse(json);
}

export async function inspectMcpServer(
  transport: ConnectorApiTransport,
  input: InspectMcpServerRequest,
  signal?: AbortSignal,
): Promise<InspectMcpServerResponse> {
  const json = await transport.postJson(CONNECTOR_API_PATHS.mcpInspect, { ...input }, signal);
  return inspectMcpServerResponseSchema.parse(json);
}

export async function saveMcpServer(
  transport: ConnectorApiTransport,
  input: SaveMcpServerRequest,
  signal?: AbortSignal,
): Promise<SaveMcpServerResponse> {
  const json = await transport.postJson(CONNECTOR_API_PATHS.mcpSave, { ...input }, signal);
  return saveMcpServerResponseSchema.parse(json);
}

export async function refreshMcpServer(
  transport: ConnectorApiTransport,
  input: RefreshMcpServerRequest,
  signal?: AbortSignal,
): Promise<RefreshMcpServerResponse> {
  const json = await transport.postJson(CONNECTOR_API_PATHS.mcpRefresh, { ...input }, signal);
  return refreshMcpServerResponseSchema.parse(json);
}

export async function approveMcpDrift(
  transport: ConnectorApiTransport,
  input: ApproveMcpDriftRequest,
  signal?: AbortSignal,
): Promise<ApproveMcpDriftResponse> {
  const json = await transport.postJson(CONNECTOR_API_PATHS.mcpApproveDrift, { ...input }, signal);
  return approveMcpDriftResponseSchema.parse(json);
}

export async function removeMcpServer(
  transport: ConnectorApiTransport,
  input: RemoveMcpServerRequest,
  signal?: AbortSignal,
): Promise<RemoveMcpServerResponse> {
  const json = await transport.postJson(CONNECTOR_API_PATHS.mcpRemove, { ...input }, signal);
  return removeMcpServerResponseSchema.parse(json);
}

export async function executeConnectorTool(
  transport: ConnectorApiTransport,
  input: ExecuteConnectorToolRequest,
  signal?: AbortSignal,
): Promise<ExecuteConnectorToolResponse> {
  const json = await transport.postJson(CONNECTOR_API_PATHS.execute, { ...input }, signal);
  return executeConnectorToolResponseSchema.parse(json);
}
