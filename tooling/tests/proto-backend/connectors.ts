import {
  callProtoConnectorRoute,
  ProtoConnectorRpcError,
} from "../../../contexts/connectors/src/client/proto-connectors.ts";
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
} from "../../../contexts/connectors/src/contract.ts";
import {
  AUTH_FAILED_DOMAIN_CODE,
  CONNECTION_NOT_FOUND_DOMAIN_CODE,
  INVALID_OAUTH_STATE_DOMAIN_CODE,
  INVALID_REQUEST_DOMAIN_CODE,
  isDaemonRpcError,
  MANIFEST_CHANGED_DURING_REVIEW_DOMAIN_CODE,
  RUNTIME_UNAVAILABLE_DOMAIN_CODE,
  StatusCode,
  UPSTREAM_ERROR_DOMAIN_CODE,
} from "../../../packages/daemon-protocol/src/index.ts";
import { connectProtoLocalDaemon } from "./local-client.ts";
import type { ProtoBackendRegistry, ProtoLocalOwnerContext } from "./registry.ts";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function mapConnectorErrorToHttpResponse(error: unknown): Response {
  const rpcErr =
    error instanceof ProtoConnectorRpcError
      ? { status: error.status, domainCode: error.domainCode }
      : isDaemonRpcError(error)
        ? { status: error.status, domainCode: error.domainCode }
        : undefined;

  if (rpcErr) {
    if (
      rpcErr.domainCode === INVALID_REQUEST_DOMAIN_CODE ||
      rpcErr.domainCode === INVALID_OAUTH_STATE_DOMAIN_CODE ||
      rpcErr.status === StatusCode.INVALID_ARGUMENT
    ) {
      return Response.json(
        { error: rpcErr.domainCode || INVALID_REQUEST_DOMAIN_CODE },
        { status: 400 },
      );
    }
    if (
      rpcErr.domainCode === CONNECTION_NOT_FOUND_DOMAIN_CODE ||
      rpcErr.status === StatusCode.NOT_FOUND
    ) {
      return Response.json({ error: CONNECTION_NOT_FOUND_DOMAIN_CODE }, { status: 404 });
    }
    if (
      rpcErr.domainCode === AUTH_FAILED_DOMAIN_CODE ||
      rpcErr.status === StatusCode.UNAUTHENTICATED
    ) {
      return Response.json({ error: AUTH_FAILED_DOMAIN_CODE }, { status: 401 });
    }
    if (
      rpcErr.domainCode === MANIFEST_CHANGED_DURING_REVIEW_DOMAIN_CODE ||
      rpcErr.status === StatusCode.FAILED_PRECONDITION
    ) {
      return Response.json({ error: MANIFEST_CHANGED_DURING_REVIEW_DOMAIN_CODE }, { status: 409 });
    }
    if (rpcErr.domainCode === UPSTREAM_ERROR_DOMAIN_CODE) {
      return Response.json({ error: UPSTREAM_ERROR_DOMAIN_CODE }, { status: 502 });
    }
    if (
      rpcErr.domainCode === RUNTIME_UNAVAILABLE_DOMAIN_CODE ||
      rpcErr.status === StatusCode.UNAVAILABLE
    ) {
      return Response.json({ error: RUNTIME_UNAVAILABLE_DOMAIN_CODE }, { status: 503 });
    }
    return Response.json({ error: rpcErr.domainCode || "rpc_error" }, { status: 500 });
  }

  return Response.json({ error: RUNTIME_UNAVAILABLE_DOMAIN_CODE }, { status: 503 });
}

function validateRouteInput(path: string, body: Record<string, unknown>): boolean {
  if (path === CONNECTOR_API_PATHS.list) return listConnectorsRequestSchema.safeParse(body).success;
  if (path === CONNECTOR_API_PATHS.oauthStart) {
    return startConnectorOAuthRequestSchema.safeParse(body).success;
  }
  if (path === CONNECTOR_API_PATHS.oauthComplete) {
    return completeConnectorOAuthRequestSchema.safeParse(body).success;
  }
  if (path === CONNECTOR_API_PATHS.tokenConnect) {
    return connectConnectorTokenRequestSchema.safeParse(body).success;
  }
  if (path === CONNECTOR_API_PATHS.disconnect) {
    return disconnectConnectorRequestSchema.safeParse(body).success;
  }
  if (path === CONNECTOR_API_PATHS.setGrant) {
    return setConnectionGrantRequestSchema.safeParse(body).success;
  }
  if (path === CONNECTOR_API_PATHS.execute) {
    return executeConnectorToolRequestSchema.safeParse(body).success;
  }
  if (path === CONNECTOR_API_PATHS.mcpInspect) {
    return inspectMcpServerRequestSchema.safeParse(body).success;
  }
  if (path === CONNECTOR_API_PATHS.mcpSave) {
    return saveMcpServerRequestSchema.safeParse(body).success;
  }
  if (path === CONNECTOR_API_PATHS.mcpRefresh) {
    return refreshMcpServerRequestSchema.safeParse(body).success;
  }
  if (path === CONNECTOR_API_PATHS.mcpApproveDrift) {
    return approveMcpDriftRequestSchema.safeParse(body).success;
  }
  if (path === CONNECTOR_API_PATHS.mcpRemove) {
    return removeMcpServerRequestSchema.safeParse(body).success;
  }
  return false;
}

async function handleLocalOwnerConnectorRoute(
  path: string,
  context: ProtoLocalOwnerContext,
  body: unknown,
): Promise<Response> {
  const payload = body === undefined ? {} : body;
  if (!isRecord(payload) || !validateRouteInput(path, payload)) {
    return Response.json({ error: INVALID_REQUEST_DOMAIN_CODE }, { status: 400 });
  }
  const client = await connectProtoLocalDaemon(context.stateDirectory);
  try {
    const result = await callProtoConnectorRoute(client.rpc, path, payload, context.signal);
    return Response.json(result, { status: 200 });
  } catch (error) {
    return mapConnectorErrorToHttpResponse(error);
  } finally {
    client.close();
  }
}

const CONNECTOR_LOCAL_OWNER_ROUTES: readonly string[] = [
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
];

/**
 * Register SIGO-851 Connectors & MCP Protobuf routes onto the shared proto test-helper registry
 * (see `docs/agents/proto-test-helpers.md`).
 */
export function registerProtoConnectorRoutes(registry: ProtoBackendRegistry): void {
  for (const route of CONNECTOR_LOCAL_OWNER_ROUTES) {
    registry.registerLocalOwnerRoute(route, (context, body) =>
      handleLocalOwnerConnectorRoute(route, context, body),
    );
  }
}
