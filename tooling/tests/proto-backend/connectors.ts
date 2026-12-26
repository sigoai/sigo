import {
  approveMcpDrift,
  completeConnectorOAuth,
  connectConnectorToken,
  disconnectConnector,
  executeConnectorTool,
  inspectMcpServer,
  listConnectors,
  pollConnectorDeviceSignIn,
  refreshMcpServer,
  removeMcpServer,
  saveMcpServer,
  setConnectionGrant,
  startConnectorDeviceSignIn,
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
  pollConnectorDeviceSignInRequestSchema,
  refreshMcpServerRequestSchema,
  removeMcpServerRequestSchema,
  saveMcpServerRequestSchema,
  setConnectionGrantRequestSchema,
  startConnectorDeviceSignInRequestSchema,
  startConnectorOAuthRequestSchema,
} from "../../../contexts/connectors/src/contract.ts";
import {
  DOMAIN_CODES,
  isDaemonRpcError,
  StatusCode,
} from "../../../packages/daemon-protocol/src/index.ts";
import type { ProtoBackendRegistry } from "./registry.ts";
import { registerTypedRoutes, typedRoute } from "./typed-routes.ts";

function mapConnectorErrorToHttpResponse(error: unknown): Response {
  if (isDaemonRpcError(error)) {
    if (
      error.domainCode === DOMAIN_CODES.INVALID_REQUEST ||
      error.domainCode === DOMAIN_CODES.INVALID_OAUTH_STATE ||
      error.status === StatusCode.INVALID_ARGUMENT
    ) {
      return Response.json(
        { error: error.domainCode || DOMAIN_CODES.INVALID_REQUEST },
        { status: 400 },
      );
    }
    if (
      error.domainCode === DOMAIN_CODES.CONNECTION_NOT_FOUND ||
      error.status === StatusCode.NOT_FOUND
    ) {
      return Response.json({ error: DOMAIN_CODES.CONNECTION_NOT_FOUND }, { status: 404 });
    }
    if (
      error.domainCode === DOMAIN_CODES.AUTH_FAILED ||
      error.status === StatusCode.UNAUTHENTICATED
    ) {
      return Response.json({ error: DOMAIN_CODES.AUTH_FAILED }, { status: 401 });
    }
    if (
      error.domainCode === DOMAIN_CODES.MANIFEST_CHANGED_DURING_REVIEW ||
      error.status === StatusCode.FAILED_PRECONDITION
    ) {
      return Response.json({ error: DOMAIN_CODES.MANIFEST_CHANGED_DURING_REVIEW }, { status: 409 });
    }
    if (error.domainCode === DOMAIN_CODES.UPSTREAM_ERROR) {
      return Response.json({ error: DOMAIN_CODES.UPSTREAM_ERROR }, { status: 502 });
    }
    if (
      error.domainCode === DOMAIN_CODES.RUNTIME_UNAVAILABLE ||
      error.status === StatusCode.UNAVAILABLE
    ) {
      return Response.json({ error: DOMAIN_CODES.RUNTIME_UNAVAILABLE }, { status: 503 });
    }
    return Response.json({ error: error.domainCode || "rpc_error" }, { status: 500 });
  }

  return Response.json({ error: DOMAIN_CODES.RUNTIME_UNAVAILABLE }, { status: 503 });
}

const CONNECTOR_ROUTES = {
  "/api/connectors/list": typedRoute(listConnectorsRequestSchema, listConnectors),
  "/api/connectors/oauth/start": typedRoute(startConnectorOAuthRequestSchema, startConnectorOAuth),
  "/api/connectors/oauth/complete": typedRoute(
    completeConnectorOAuthRequestSchema,
    completeConnectorOAuth,
  ),
  "/api/connectors/device/start": typedRoute(
    startConnectorDeviceSignInRequestSchema,
    startConnectorDeviceSignIn,
  ),
  "/api/connectors/device/poll": typedRoute(
    pollConnectorDeviceSignInRequestSchema,
    pollConnectorDeviceSignIn,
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
