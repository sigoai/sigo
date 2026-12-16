import {
  clearQuotaWindow,
  connectCustomEndpoint,
  connectModelCredential,
  detectCliAgents,
  disconnectModelCredential,
  discoverCustomModels,
  getCredentialBalance,
  getModelAccessOverview,
  getQuotaStatus,
  ModelAccessRequestError,
  recheckModelCredential,
  replaceModelCredential,
  reportQuotaWindow,
  startCodingPlanSignIn,
  updateModelSlots,
} from "../../../contexts/model-access/src/client.ts";
import {
  clearQuotaRequestSchema,
  connectCustomEndpointRequestSchema,
  connectModelCredentialRequestSchema,
  disconnectModelCredentialRequestSchema,
  discoverCustomModelsRequestSchema,
  getCredentialBalanceRequestSchema,
  modelAccessOverviewRequestSchema,
  recheckModelCredentialRequestSchema,
  replaceModelCredentialRequestSchema,
  reportQuotaRequestSchema,
  startCodingPlanSignInRequestSchema,
  updateModelSlotsRequestSchema,
} from "../../../contexts/model-access/src/contract.ts";
import { RUNTIME_UNAVAILABLE_DOMAIN_CODE } from "../../../packages/daemon-protocol/src/index.ts";
import { redeemProtoLocalOwnerCookie } from "./local-owner.ts";
import type { ProtoBackendRegistry } from "./registry.ts";
import { registerTypedRoutes, typedRoute } from "./typed-routes.ts";

/** Path-style names that specs use for Model Access calls; no product client sends them. */
export const MODEL_ACCESS_TEST_PATHS = {
  overview: "/api/models/overview",
  connectCredential: "/api/models/credentials/connect",
  discoverCustomModels: "/api/models/custom/models",
  connectCustomEndpoint: "/api/models/credentials/connect-custom",
  replaceCredential: "/api/models/credentials/replace",
  recheckCredential: "/api/models/credentials/recheck",
  disconnectCredential: "/api/models/credentials/disconnect",
  getCredentialBalance: "/api/models/credentials/balance",
  updateSlots: "/api/models/slots/update",
  reportQuota: "/api/models/quota/report",
  clearQuota: "/api/models/quota/clear",
  signIn: "/api/models/sign-in",
  detectCli: "/api/models/cli/detect",
  getQuota: "/api/models/quota",
} as const;

function mapModelAccessErrorToHttpResponse(error: unknown): Response {
  if (error instanceof ModelAccessRequestError) {
    return Response.json(
      {
        error: error.code,
        message: error.message,
        ...(error.normalizedError !== undefined && { normalizedError: error.normalizedError }),
      },
      { status: error.status },
    );
  }
  return Response.json({ error: RUNTIME_UNAVAILABLE_DOMAIN_CODE }, { status: 503 });
}

const MODEL_ACCESS_ROUTES = {
  [MODEL_ACCESS_TEST_PATHS.overview]: typedRoute(
    modelAccessOverviewRequestSchema,
    getModelAccessOverview,
  ),
  [MODEL_ACCESS_TEST_PATHS.connectCredential]: typedRoute(
    connectModelCredentialRequestSchema,
    connectModelCredential,
  ),
  [MODEL_ACCESS_TEST_PATHS.discoverCustomModels]: typedRoute(
    discoverCustomModelsRequestSchema,
    discoverCustomModels,
  ),
  [MODEL_ACCESS_TEST_PATHS.connectCustomEndpoint]: typedRoute(
    connectCustomEndpointRequestSchema,
    connectCustomEndpoint,
  ),
  [MODEL_ACCESS_TEST_PATHS.replaceCredential]: typedRoute(
    replaceModelCredentialRequestSchema,
    replaceModelCredential,
  ),
  [MODEL_ACCESS_TEST_PATHS.recheckCredential]: typedRoute(
    recheckModelCredentialRequestSchema,
    recheckModelCredential,
  ),
  [MODEL_ACCESS_TEST_PATHS.disconnectCredential]: typedRoute(
    disconnectModelCredentialRequestSchema,
    disconnectModelCredential,
  ),
  [MODEL_ACCESS_TEST_PATHS.getCredentialBalance]: typedRoute(
    getCredentialBalanceRequestSchema,
    getCredentialBalance,
  ),
  [MODEL_ACCESS_TEST_PATHS.updateSlots]: typedRoute(
    updateModelSlotsRequestSchema,
    updateModelSlots,
  ),
  [MODEL_ACCESS_TEST_PATHS.reportQuota]: typedRoute(reportQuotaRequestSchema, reportQuotaWindow),
  [MODEL_ACCESS_TEST_PATHS.clearQuota]: typedRoute(clearQuotaRequestSchema, clearQuotaWindow),
  [MODEL_ACCESS_TEST_PATHS.signIn]: typedRoute(
    startCodingPlanSignInRequestSchema,
    startCodingPlanSignIn,
  ),
  [MODEL_ACCESS_TEST_PATHS.detectCli]: () => detectCliAgents,
  [MODEL_ACCESS_TEST_PATHS.getQuota]: () => getQuotaStatus,
};

const REMOVED_LEGACY_MODEL_ROUTES: readonly string[] = [
  "/api/models/credentials/upsert",
  "/api/models/credentials/delete",
];

/**
 * Register SIGO-848 Model Access Protobuf routes onto the shared proto test-helper registry
 * (see `docs/agents/proto-test-helpers.md`).
 */
export function registerProtoModelAccessRoutes(registry: ProtoBackendRegistry): void {
  registerTypedRoutes(registry, MODEL_ACCESS_ROUTES, mapModelAccessErrorToHttpResponse);
  for (const route of REMOVED_LEGACY_MODEL_ROUTES) {
    registry.registerLocalOwnerRoute(route, async (context, body) => {
      const cookie = await redeemProtoLocalOwnerCookie(context.stateDirectory, context.origin);
      return fetch(new URL(route, context.origin), {
        method: "POST",
        headers: { Origin: context.origin, "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify(body ?? {}),
        ...(context.signal && { signal: context.signal }),
      });
    });
  }
}
