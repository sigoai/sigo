import {
  ConnectorsService,
  createProto,
  McpDiscoverSignInSchema,
  McpNoSignInSchema,
  McpTokenSignInSchema,
  type AddMcpServerRequest as ProtoAddMcpServerRequest,
  type DaemonRpcClient,
} from "@sigo/daemon-protocol";

import type {
  AddMcpServerRequest,
  AddMcpServerResponse,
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
  ListConnectorsRequest,
  ListConnectorsResponse,
  McpServerSignIn,
  PollConnectorDeviceSignInRequest,
  PollConnectorDeviceSignInResponse,
  RefreshMcpServerRequest,
  RefreshMcpServerResponse,
  RemoveMcpServerRequest,
  RemoveMcpServerResponse,
  SetConnectionGrantRequest,
  SetConnectionGrantResponse,
  StartConnectorDeviceSignInRequest,
  StartConnectorDeviceSignInResponse,
  StartConnectorOAuthRequest,
  StartConnectorOAuthResponse,
} from "../contract.ts";
import {
  decodeProtoAddMcpResponse,
  decodeProtoApproveMcpDriftResponse,
  decodeProtoCompleteOAuthResponse,
  decodeProtoConnectTokenResponse,
  decodeProtoDisconnectResponse,
  decodeProtoExecuteToolResponse,
  decodeProtoListConnectorsResponse,
  decodeProtoPollDeviceSignInResponse,
  decodeProtoRefreshMcpResponse,
  decodeProtoRemoveMcpResponse,
  decodeProtoSetGrantResponse,
  decodeProtoStartDeviceSignInResponse,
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
      ...(input.reconnectConnectionId !== undefined && {
        reconnectConnectionId: input.reconnectConnectionId,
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
    {
      state: input.state,
      ...(input.code !== undefined && { code: input.code }),
      ...(input.error !== undefined && { error: input.error }),
      ...(input.issuer !== undefined && { issuer: input.issuer }),
    },
    signal && { signal },
  );
  return decodeProtoCompleteOAuthResponse(resp);
}

export async function startConnectorDeviceSignIn(
  rpc: DaemonRpcClient,
  input: StartConnectorDeviceSignInRequest,
  signal?: AbortSignal,
): Promise<StartConnectorDeviceSignInResponse> {
  const resp = await rpc.unary(
    ConnectorsService.method.startConnectorDeviceSignIn,
    {
      connectorId: input.connectorId,
      ...(input.botId !== undefined && { botId: input.botId }),
      ...(input.grantLevel !== undefined && { grantLevel: input.grantLevel }),
      ...(input.reconnectConnectionId !== undefined && {
        reconnectConnectionId: input.reconnectConnectionId,
      }),
    },
    signal && { signal },
  );
  return decodeProtoStartDeviceSignInResponse(resp);
}

export async function pollConnectorDeviceSignIn(
  rpc: DaemonRpcClient,
  input: PollConnectorDeviceSignInRequest,
  signal?: AbortSignal,
): Promise<PollConnectorDeviceSignInResponse> {
  const resp = await rpc.unary(
    ConnectorsService.method.pollConnectorDeviceSignIn,
    { signInId: input.signInId },
    signal && { signal },
  );
  return decodeProtoPollDeviceSignInResponse(resp);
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
      ...(input.reconnectConnectionId !== undefined && {
        reconnectConnectionId: input.reconnectConnectionId,
      }),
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
    },
    signal && { signal },
  );
  return decodeProtoSetGrantResponse(resp);
}

function encodeSignIn(signIn: McpServerSignIn): ProtoAddMcpServerRequest["signIn"] {
  switch (signIn.method) {
    case "discover": {
      const { returnTo } = signIn;
      return { case: "discover", value: createProto(McpDiscoverSignInSchema, { returnTo }) };
    }
    case "token":
      return {
        case: "token",
        value: createProto(McpTokenSignInSchema, { token: signIn.token.trim() }),
      };
    case "none":
      return { case: "none", value: createProto(McpNoSignInSchema, {}) };
  }
}

export async function addMcpServer(
  rpc: DaemonRpcClient,
  input: AddMcpServerRequest,
  signal?: AbortSignal,
): Promise<AddMcpServerResponse> {
  const resp = await rpc.unary(
    ConnectorsService.method.addMcpServer,
    {
      serverUrl: input.serverUrl,
      signIn: encodeSignIn(input.signIn),
      ...(input.botId !== undefined && { botId: input.botId }),
    },
    signal && { signal },
  );
  return decodeProtoAddMcpResponse(resp);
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
      expectedManifestHash: input.expectedManifestHash,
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
