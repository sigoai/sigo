import {
  approveMcpDrift,
  completeConnectorOAuth,
  connectConnectorToken,
  disconnectConnector,
  executeConnectorTool,
  inspectMcpServer,
  listConnectors,
  refreshMcpServer,
  removeMcpServer,
  saveMcpServer,
  setConnectionGrant,
  startConnectorOAuth,
} from "../../../contexts/connectors/src/client.ts";
import {
  approveMcpDriftRequestSchema,
  completeConnectorOAuthRequestSchema,
  connectConnectorTokenRequestSchema,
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
import type { ProtoBackendRegistry } from "./registry.ts";
import { registerTypedRoutes, typedRoute } from "./typed-routes.ts";

function mapConnectorErrorToHttpResponse(error: unknown): Response {
  if (isDaemonRpcError(error)) {
    if (
      error.domainCode === INVALID_REQUEST_DOMAIN_CODE ||
      error.domainCode === INVALID_OAUTH_STATE_DOMAIN_CODE ||
      error.status === StatusCode.INVALID_ARGUMENT
    ) {
      return Response.json(
        { error: error.domainCode || INVALID_REQUEST_DOMAIN_CODE },
        { status: 400 },
      );
    }
    if (
      error.domainCode === CONNECTION_NOT_FOUND_DOMAIN_CODE ||
      error.status === StatusCode.NOT_FOUND
    ) {
      return Response.json({ error: CONNECTION_NOT_FOUND_DOMAIN_CODE }, { status: 404 });
    }
    if (
      error.domainCode === AUTH_FAILED_DOMAIN_CODE ||
      error.status === StatusCode.UNAUTHENTICATED
    ) {
      return Response.json({ error: AUTH_FAILED_DOMAIN_CODE }, { status: 401 });
    }
    if (
      error.domainCode === MANIFEST_CHANGED_DURING_REVIEW_DOMAIN_CODE ||
      error.status === StatusCode.FAILED_PRECONDITION
    ) {
      return Response.json({ error: MANIFEST_CHANGED_DURING_REVIEW_DOMAIN_CODE }, { status: 409 });
    }
    if (error.domainCode === UPSTREAM_ERROR_DOMAIN_CODE) {
      return Response.json({ error: UPSTREAM_ERROR_DOMAIN_CODE }, { status: 502 });
    }
    if (
      error.domainCode === RUNTIME_UNAVAILABLE_DOMAIN_CODE ||
      error.status === StatusCode.UNAVAILABLE
    ) {
      return Response.json({ error: RUNTIME_UNAVAILABLE_DOMAIN_CODE }, { status: 503 });
    }
    return Response.json({ error: error.domainCode || "rpc_error" }, { status: 500 });
  }

  return Response.json({ error: RUNTIME_UNAVAILABLE_DOMAIN_CODE }, { status: 503 });
}

const CONNECTOR_ROUTES = {
  "/api/connectors/list": typedRoute(listConnectorsRequestSchema, listConnectors),
  "/api/connectors/oauth/start": typedRoute(startConnectorOAuthRequestSchema, startConnectorOAuth),
  "/api/connectors/oauth/complete": typedRoute(
    completeConnectorOAuthRequestSchema,
    completeConnectorOAuth,
  ),
  "/api/connectors/token/connect": typedRoute(
    connectConnectorTokenRequestSchema,
    connectConnectorToken,
  ),
  "/api/connectors/disconnect": typedRoute(disconnectConnectorRequestSchema, disconnectConnector),
  "/api/connectors/grants/set": typedRoute(setConnectionGrantRequestSchema, setConnectionGrant),
  "/api/connectors/mcp/inspect": typedRoute(inspectMcpServerRequestSchema, inspectMcpServer),
  "/api/connectors/mcp/save": typedRoute(saveMcpServerRequestSchema, saveMcpServer),
  "/api/connectors/mcp/refresh": typedRoute(refreshMcpServerRequestSchema, refreshMcpServer),
  "/api/connectors/mcp/approve-drift": typedRoute(approveMcpDriftRequestSchema, approveMcpDrift),
  "/api/connectors/mcp/remove": typedRoute(removeMcpServerRequestSchema, removeMcpServer),
  "/api/connectors/execute": typedRoute(executeConnectorToolRequestSchema, executeConnectorTool),
};

/**
 * Register SIGO-851 Connectors & MCP Protobuf routes onto the shared proto test-helper registry
 * (see `docs/agents/proto-test-helpers.md`).
 */
export function registerProtoConnectorRoutes(registry: ProtoBackendRegistry): void {
  registerTypedRoutes(registry, CONNECTOR_ROUTES, mapConnectorErrorToHttpResponse);
}
