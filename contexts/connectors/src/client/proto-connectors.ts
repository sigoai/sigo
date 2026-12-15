import {
  ConnectorsService,
  createDaemonRpcClient,
  isDaemonRpcError,
  type DaemonRpcClient,
  type StatusCode,
} from "@sigo/daemon-protocol";
import { openLocalSession, type Carrier } from "@sigo/secure-channel";

import type { ConnectorApiTransport } from "../client.ts";
import {
  approveMcpDriftRequestSchema,
  completeConnectorOAuthRequestSchema,
  connectConnectorTokenRequestSchema,
  CONNECTOR_API_PATHS,
  disconnectConnectorRequestSchema,
  executeConnectorToolRequestSchema,
  inspectMcpServerRequestSchema,
  listConnectorsRequestSchema,
  refreshMcpServerRequestSchema,
  removeMcpServerRequestSchema,
  saveMcpServerRequestSchema,
  setConnectionGrantRequestSchema,
  startConnectorOAuthRequestSchema,
} from "../contract.ts";
import {
  decodeProtoApproveMcpDriftResponse,
  decodeProtoCompleteOAuthResponse,
  decodeProtoConnectTokenResponse,
  decodeProtoDisconnectResponse,
  decodeProtoExecuteToolResponse,
  decodeProtoInspectMcpResponse,
  decodeProtoListConnectorsResponse,
  decodeProtoRefreshMcpResponse,
  decodeProtoRemoveMcpResponse,
  decodeProtoSaveMcpResponse,
  decodeProtoSetGrantResponse,
  decodeProtoStartOAuthResponse,
} from "./proto-connectors-decode.ts";

/** All 12 Connector API paths served by `sigo.connectors.v1.ConnectorsService` in `sigo-runtime`. */
export const PROTO_CONNECTOR_PATHS: ReadonlySet<string> = new Set([
  CONNECTOR_API_PATHS.list,
  CONNECTOR_API_PATHS.oauthStart,
  CONNECTOR_API_PATHS.oauthComplete,
  CONNECTOR_API_PATHS.tokenConnect,
  CONNECTOR_API_PATHS.disconnect,
  CONNECTOR_API_PATHS.setGrant,
  CONNECTOR_API_PATHS.execute,
  CONNECTOR_API_PATHS.mcpInspect,
  CONNECTOR_API_PATHS.mcpSave,
  CONNECTOR_API_PATHS.mcpRefresh,
  CONNECTOR_API_PATHS.mcpApproveDrift,
  CONNECTOR_API_PATHS.mcpRemove,
]);

/** Typed RPC error surfaced when a `ConnectorsService` proto call returns a non-OK trailer. */
export class ProtoConnectorRpcError extends Error {
  override name = "ProtoConnectorRpcError";
  readonly status: StatusCode;
  readonly domainCode: string;
  readonly rpcMessage: string;

  constructor(status: StatusCode, domainCode: string, message: string) {
    super(domainCode ? `${domainCode}: ${message}` : message);
    this.status = status;
    this.domainCode = domainCode;
    this.rpcMessage = message;
  }
}

function mapConnectorRpcError(error: unknown): never {
  if (isDaemonRpcError(error)) {
    throw new ProtoConnectorRpcError(error.status, error.domainCode, error.rpcMessage);
  }
  throw error;
}

/** Invoke a `ConnectorsService` Protobuf RPC corresponding to a `/api/connectors/*` contract route. */
export async function callProtoConnectorRoute(
  rpc: DaemonRpcClient,
  path: string,
  body: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<unknown> {
  const callOptions = signal ? { signal } : undefined;
  try {
    if (path === CONNECTOR_API_PATHS.list) {
      const req = listConnectorsRequestSchema.parse(body);
      const resp = await rpc.unary(
        ConnectorsService.method.listConnectors,
        { ...(req.botId !== undefined && { botId: req.botId }) },
        callOptions,
      );
      return decodeProtoListConnectorsResponse(resp);
    }
    if (path === CONNECTOR_API_PATHS.oauthStart) {
      const req = startConnectorOAuthRequestSchema.parse(body);
      const resp = await rpc.unary(
        ConnectorsService.method.startConnectorOAuth,
        {
          connectorId: req.connectorId,
          returnTo: req.returnTo,
          ...(req.botId !== undefined && { botId: req.botId }),
          ...(req.grantLevel !== undefined && { grantLevel: req.grantLevel }),
          ...(req.ownWriteAuto !== undefined && { ownWriteAuto: req.ownWriteAuto }),
          ...(req.clientId !== undefined && { clientId: req.clientId }),
          ...(req.scopes !== undefined && { scopes: [...req.scopes] }),
          ...(req.relayOrigin !== undefined && { relayOrigin: req.relayOrigin }),
          ...(req.authorizeUrlOverride !== undefined && {
            authorizeUrlOverride: req.authorizeUrlOverride,
          }),
          ...(req.tokenUrlOverride !== undefined && { tokenUrlOverride: req.tokenUrlOverride }),
          ...(req.apiBaseUrlOverride !== undefined && {
            apiBaseUrlOverride: req.apiBaseUrlOverride,
          }),
        },
        callOptions,
      );
      return decodeProtoStartOAuthResponse(resp);
    }
    if (path === CONNECTOR_API_PATHS.oauthComplete) {
      const req = completeConnectorOAuthRequestSchema.parse(body);
      const resp = await rpc.unary(
        ConnectorsService.method.completeConnectorOAuth,
        { state: req.state, code: req.code },
        callOptions,
      );
      return decodeProtoCompleteOAuthResponse(resp);
    }
    if (path === CONNECTOR_API_PATHS.tokenConnect) {
      const req = connectConnectorTokenRequestSchema.parse(body);
      const resp = await rpc.unary(
        ConnectorsService.method.connectConnectorToken,
        {
          connectorId: req.connectorId,
          token: req.token,
          ...(req.botId !== undefined && { botId: req.botId }),
          ...(req.grantLevel !== undefined && { grantLevel: req.grantLevel }),
          ...(req.ownWriteAuto !== undefined && { ownWriteAuto: req.ownWriteAuto }),
          ...(req.apiBaseUrlOverride !== undefined && {
            apiBaseUrlOverride: req.apiBaseUrlOverride,
          }),
          ...(req.displayName !== undefined && { displayName: req.displayName }),
        },
        callOptions,
      );
      return decodeProtoConnectTokenResponse(resp);
    }
    if (path === CONNECTOR_API_PATHS.disconnect) {
      const req = disconnectConnectorRequestSchema.parse(body);
      const resp = await rpc.unary(
        ConnectorsService.method.disconnectConnector,
        { connectionId: req.connectionId },
        callOptions,
      );
      return decodeProtoDisconnectResponse(resp);
    }
    if (path === CONNECTOR_API_PATHS.setGrant) {
      const req = setConnectionGrantRequestSchema.parse(body);
      const resp = await rpc.unary(
        ConnectorsService.method.setConnectionGrant,
        {
          botId: req.botId,
          connectionId: req.connectionId,
          level: req.level,
          ...(req.ownWriteAuto !== undefined && { ownWriteAuto: req.ownWriteAuto }),
        },
        callOptions,
      );
      return decodeProtoSetGrantResponse(resp);
    }
    if (path === CONNECTOR_API_PATHS.execute) {
      const req = executeConnectorToolRequestSchema.parse(body);
      const resp = await rpc.unary(
        ConnectorsService.method.executeConnectorTool,
        {
          botId: req.botId,
          connectionId: req.connectionId,
          toolName: req.toolName,
          argsJson: JSON.stringify(req.args),
          ...(req.tainted !== undefined && { tainted: req.tainted }),
          ...(req.guardrailApproved !== undefined && { guardrailApproved: req.guardrailApproved }),
        },
        callOptions,
      );
      return decodeProtoExecuteToolResponse(resp);
    }
    if (path === CONNECTOR_API_PATHS.mcpInspect) {
      const req = inspectMcpServerRequestSchema.parse(body);
      const resp = await rpc.unary(
        ConnectorsService.method.inspectMcpServer,
        {
          serverUrl: req.serverUrl,
          ...(req.bearerToken !== undefined && { bearerToken: req.bearerToken }),
        },
        callOptions,
      );
      return decodeProtoInspectMcpResponse(resp);
    }
    if (path === CONNECTOR_API_PATHS.mcpSave) {
      const req = saveMcpServerRequestSchema.parse(body);
      const resp = await rpc.unary(
        ConnectorsService.method.saveMcpServer,
        {
          serverUrl: req.serverUrl,
          serverName: req.serverName,
          expectedManifestHash: req.expectedManifestHash,
          ...(req.bearerToken !== undefined && { bearerToken: req.bearerToken }),
          ...(req.botId !== undefined && { botId: req.botId }),
          ...(req.grantLevel !== undefined && { grantLevel: req.grantLevel }),
          ...(req.ownWriteAuto !== undefined && { ownWriteAuto: req.ownWriteAuto }),
        },
        callOptions,
      );
      return decodeProtoSaveMcpResponse(resp);
    }
    if (path === CONNECTOR_API_PATHS.mcpRefresh) {
      const req = refreshMcpServerRequestSchema.parse(body);
      const resp = await rpc.unary(
        ConnectorsService.method.refreshMcpServer,
        { connectionId: req.connectionId },
        callOptions,
      );
      return decodeProtoRefreshMcpResponse(resp);
    }
    if (path === CONNECTOR_API_PATHS.mcpApproveDrift) {
      const req = approveMcpDriftRequestSchema.parse(body);
      const resp = await rpc.unary(
        ConnectorsService.method.approveMcpDrift,
        {
          connectionId: req.connectionId,
          ...(req.expectedManifestHash !== undefined && {
            expectedManifestHash: req.expectedManifestHash,
          }),
        },
        callOptions,
      );
      return decodeProtoApproveMcpDriftResponse(resp);
    }
    if (path === CONNECTOR_API_PATHS.mcpRemove) {
      const req = removeMcpServerRequestSchema.parse(body);
      const resp = await rpc.unary(
        ConnectorsService.method.removeMcpServer,
        { connectionId: req.connectionId },
        callOptions,
      );
      return decodeProtoRemoveMcpResponse(resp);
    }
  } catch (error) {
    mapConnectorRpcError(error);
  }
  throw new Error(`Unsupported proto Connector route: ${path}`);
}

/**
 * Create a `ConnectorApiTransport` routing all 12 `/api/connectors/*` routes over
 * `sigo.connectors.v1.ConnectorsService` Protobuf RPCs.
 */
export function createProtoConnectorTransport(
  openCarrier: (signal?: AbortSignal) => Carrier | Promise<Carrier>,
  fallback: ConnectorApiTransport,
): ConnectorApiTransport {
  return {
    async postJson(path, body, signal) {
      if (!PROTO_CONNECTOR_PATHS.has(path)) {
        return fallback.postJson(path, body, signal);
      }
      const carrier = await openCarrier(signal);
      const session = await openLocalSession(carrier, "initiator");
      const rpc = createDaemonRpcClient(session, { acceptServerStreams: false });
      try {
        return await callProtoConnectorRoute(rpc, path, body, signal);
      } finally {
        rpc.dispose();
        session.close();
      }
    },
  };
}
