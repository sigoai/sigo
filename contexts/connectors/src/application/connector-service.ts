import type { ConnectorFetchOptions } from "../infrastructure/http-adapters.ts";
import { createConnectorGrantMethods } from "./connector-grant-service.ts";
import { createConnectorMcpMethods } from "./connector-mcp-service.ts";
import { createConnectorOAuthMethods } from "./connector-oauth-service.ts";
import type { ConnectorService, ConnectorServiceOptions } from "./connector-service-types.ts";
import { createConnectorToolMethods } from "./connector-tool-service.ts";

export {
  ConnectorServiceError,
  type ConnectorServiceErrorCode,
} from "./connector-service-types.ts";
export type {
  ConnectorService,
  ConnectorServiceOptions,
  ImportBotGrantsResult,
  OpenConnectorGuardrailInput,
} from "./connector-service-types.ts";

/** Construct the authoritative `@sigo/connectors` application service. */
export function createConnectorService(options: ConnectorServiceOptions): ConnectorService {
  const { store } = options;
  const clock = options.now ?? (() => Date.now());
  const fetchOptions: ConnectorFetchOptions = {
    ...(options.fetchImpl !== undefined && { fetchImpl: options.fetchImpl }),
  };

  const grants = createConnectorGrantMethods(options, clock);
  const oauth = createConnectorOAuthMethods(options, clock, fetchOptions);
  const mcp = createConnectorMcpMethods(options, clock, fetchOptions);
  const tools = createConnectorToolMethods(options, clock, fetchOptions);

  return {
    environmentId: store.environmentId,
    store,
    ...grants,
    ...oauth,
    ...mcp,
    ...tools,
  };
}
