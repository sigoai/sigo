import { ConnectorsService, type DaemonRpcClient } from "@sigo/daemon-protocol";

import type {
  ApproveMcpDriftRequest,
  ApproveMcpDriftResponse,
  CompleteConnectorOAuthRequest,
  CompleteConnectorOAuthResponse,
  ConnectConnectorTokenRequest,
  ConnectConnectorTokenResponse,
  DisconnectConnectorRequest,
  DisconnectConnectorResponse,
  ExecuteConnectorToolRequest,
  ExecuteConnectorToolResponse,
  InspectMcpServerRequest,
  InspectMcpServerResponse,
  ListConnectorsRequest,
  ListConnectorsResponse,
  RefreshMcpServerRequest,
  RefreshMcpServerResponse,
  RemoveMcpServerRequest,
  RemoveMcpServerResponse,
  SaveMcpServerRequest,
  SaveMcpServerResponse,
  SetConnectionGrantRequest,
  SetConnectionGrantResponse,
  StartConnectorOAuthRequest,
  StartConnectorOAuthResponse,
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

export async function listConnectors(
  rpc: DaemonRpcClient,
  input: ListConnectorsRequest = {},
  signal?: AbortSignal,
): Promise<ListConnectorsResponse> {
  const resp = await rpc.unary(
    ConnectorsService.method.listConnectors,
    { ...(input.botId !== undefined && { botId: input.botId }) },
    signal && { signal },
  );
  return decodeProtoListConnectorsResponse(resp);
}

export async function startConnectorOAuth(
  rpc: DaemonRpcClient,
  input: StartConnectorOAuthRequest,
  signal?: AbortSignal,
): Promise<StartConnectorOAuthResponse> {
  const resp = await rpc.unary(
    ConnectorsService.method.startConnectorOAuth,
    {
      connectorId: input.connectorId,
      returnTo: input.returnTo,
      ...(input.botId !== undefined && { botId: input.botId }),
      ...(input.grantLevel !== undefined && { grantLevel: input.grantLevel }),
      ...(input.ownWriteAuto !== undefined && { ownWriteAuto: input.ownWriteAuto }),
      ...(input.clientId !== undefined && { clientId: input.clientId }),
      ...(input.scopes !== undefined && { scopes: [...input.scopes] }),
      ...(input.relayOrigin !== undefined && { relayOrigin: input.relayOrigin }),
      ...(input.authorizeUrlOverride !== undefined && {
        authorizeUrlOverride: input.authorizeUrlOverride,
      }),
      ...(input.tokenUrlOverride !== undefined && { tokenUrlOverride: input.tokenUrlOverride }),
      ...(input.apiBaseUrlOverride !== undefined && {
        apiBaseUrlOverride: input.apiBaseUrlOverride,
      }),
    },
    signal && { signal },
  );
  return decodeProtoStartOAuthResponse(resp);
}

export async function completeConnectorOAuth(
  rpc: DaemonRpcClient,
  input: CompleteConnectorOAuthRequest,
  signal?: AbortSignal,
): Promise<CompleteConnectorOAuthResponse> {
  const resp = await rpc.unary(
    ConnectorsService.method.completeConnectorOAuth,
    { state: input.state, code: input.code },
    signal && { signal },
  );
  return decodeProtoCompleteOAuthResponse(resp);
}

export async function connectConnectorToken(
  rpc: DaemonRpcClient,
  input: ConnectConnectorTokenRequest,
  signal?: AbortSignal,
): Promise<ConnectConnectorTokenResponse> {
  const resp = await rpc.unary(
    ConnectorsService.method.connectConnectorToken,
    {
      connectorId: input.connectorId,
      token: input.token.trim(),
      ...(input.botId !== undefined && { botId: input.botId }),
      ...(input.grantLevel !== undefined && { grantLevel: input.grantLevel }),
      ...(input.ownWriteAuto !== undefined && { ownWriteAuto: input.ownWriteAuto }),
      ...(input.apiBaseUrlOverride !== undefined && {
        apiBaseUrlOverride: input.apiBaseUrlOverride,
      }),
      ...(input.displayName !== undefined && { displayName: input.displayName.trim() }),
    },
    signal && { signal },
  );
  return decodeProtoConnectTokenResponse(resp);
}

export async function disconnectConnector(
  rpc: DaemonRpcClient,
  input: DisconnectConnectorRequest,
  signal?: AbortSignal,
): Promise<DisconnectConnectorResponse> {
  const resp = await rpc.unary(
    ConnectorsService.method.disconnectConnector,
    { connectionId: input.connectionId },
    signal && { signal },
  );
  return decodeProtoDisconnectResponse(resp);
}

export async function setConnectionGrant(
  rpc: DaemonRpcClient,
  input: SetConnectionGrantRequest,
  signal?: AbortSignal,
): Promise<SetConnectionGrantResponse> {
  const resp = await rpc.unary(
    ConnectorsService.method.setConnectionGrant,
    {
      botId: input.botId,
      connectionId: input.connectionId,
      level: input.level,
      ...(input.ownWriteAuto !== undefined && { ownWriteAuto: input.ownWriteAuto }),
    },
    signal && { signal },
  );
  return decodeProtoSetGrantResponse(resp);
}

export async function inspectMcpServer(
  rpc: DaemonRpcClient,
  input: InspectMcpServerRequest,
  signal?: AbortSignal,
): Promise<InspectMcpServerResponse> {
  const resp = await rpc.unary(
    ConnectorsService.method.inspectMcpServer,
    {
      serverUrl: input.serverUrl,
      ...(input.bearerToken !== undefined && { bearerToken: input.bearerToken.trim() }),
    },
    signal && { signal },
  );
  return decodeProtoInspectMcpResponse(resp);
}

export async function saveMcpServer(
  rpc: DaemonRpcClient,
  input: SaveMcpServerRequest,
  signal?: AbortSignal,
): Promise<SaveMcpServerResponse> {
  const resp = await rpc.unary(
    ConnectorsService.method.saveMcpServer,
    {
      serverUrl: input.serverUrl,
      serverName: input.serverName.trim(),
      expectedManifestHash: input.expectedManifestHash,
      ...(input.bearerToken !== undefined && { bearerToken: input.bearerToken.trim() }),
      ...(input.botId !== undefined && { botId: input.botId }),
      ...(input.grantLevel !== undefined && { grantLevel: input.grantLevel }),
      ...(input.ownWriteAuto !== undefined && { ownWriteAuto: input.ownWriteAuto }),
    },
    signal && { signal },
  );
  return decodeProtoSaveMcpResponse(resp);
}

export async function refreshMcpServer(
  rpc: DaemonRpcClient,
  input: RefreshMcpServerRequest,
  signal?: AbortSignal,
): Promise<RefreshMcpServerResponse> {
  const resp = await rpc.unary(
    ConnectorsService.method.refreshMcpServer,
    { connectionId: input.connectionId },
    signal && { signal },
  );
  return decodeProtoRefreshMcpResponse(resp);
}

export async function approveMcpDrift(
  rpc: DaemonRpcClient,
  input: ApproveMcpDriftRequest,
  signal?: AbortSignal,
): Promise<ApproveMcpDriftResponse> {
  const resp = await rpc.unary(
    ConnectorsService.method.approveMcpDrift,
    {
      connectionId: input.connectionId,
      ...(input.expectedManifestHash !== undefined && {
        expectedManifestHash: input.expectedManifestHash,
      }),
    },
    signal && { signal },
  );
  return decodeProtoApproveMcpDriftResponse(resp);
}

export async function removeMcpServer(
  rpc: DaemonRpcClient,
  input: RemoveMcpServerRequest,
  signal?: AbortSignal,
): Promise<RemoveMcpServerResponse> {
  const resp = await rpc.unary(
    ConnectorsService.method.removeMcpServer,
    { connectionId: input.connectionId },
    signal && { signal },
  );
  return decodeProtoRemoveMcpResponse(resp);
}

export async function executeConnectorTool(
  rpc: DaemonRpcClient,
  input: ExecuteConnectorToolRequest,
  signal?: AbortSignal,
): Promise<ExecuteConnectorToolResponse> {
  const resp = await rpc.unary(
    ConnectorsService.method.executeConnectorTool,
    {
      botId: input.botId,
      connectionId: input.connectionId,
      toolName: input.toolName,
      argsJson: JSON.stringify(input.args),
      ...(input.tainted !== undefined && { tainted: input.tainted }),
      ...(input.guardrailApproved !== undefined && { guardrailApproved: input.guardrailApproved }),
    },
    signal && { signal },
  );
  return decodeProtoExecuteToolResponse(resp);
}
