import {
  callProtoModelAccessRoute,
  ModelAccessRequestError,
} from "../../../contexts/model-access/src/client/proto-model-access.ts";
import {
  MODEL_ACCESS_API_PATHS,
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
import {
  INVALID_REQUEST_DOMAIN_CODE,
  RUNTIME_UNAVAILABLE_DOMAIN_CODE,
} from "../../../packages/daemon-protocol/src/index.ts";
import { connectProtoLocalDaemon } from "./local-client.ts";
import { redeemProtoLocalOwnerCookie } from "./local-owner.ts";
import type { ProtoBackendRegistry, ProtoLocalOwnerContext } from "./registry.ts";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function validateRouteInput(path: string, body: Record<string, unknown>): boolean {
  switch (path) {
    case MODEL_ACCESS_API_PATHS.overview:
      return modelAccessOverviewRequestSchema.safeParse(body).success;
    case MODEL_ACCESS_API_PATHS.detectCli:
    case MODEL_ACCESS_API_PATHS.getQuota:
      return true;
    case MODEL_ACCESS_API_PATHS.updateSlots:
      return updateModelSlotsRequestSchema.safeParse(body).success;
    case MODEL_ACCESS_API_PATHS.connectCredential:
      return connectModelCredentialRequestSchema.safeParse(body).success;
    case MODEL_ACCESS_API_PATHS.discoverCustomModels:
      return discoverCustomModelsRequestSchema.safeParse(body).success;
    case MODEL_ACCESS_API_PATHS.connectCustomEndpoint:
      return connectCustomEndpointRequestSchema.safeParse(body).success;
    case MODEL_ACCESS_API_PATHS.replaceCredential:
      return replaceModelCredentialRequestSchema.safeParse(body).success;
    case MODEL_ACCESS_API_PATHS.recheckCredential:
      return recheckModelCredentialRequestSchema.safeParse(body).success;
    case MODEL_ACCESS_API_PATHS.disconnectCredential:
      return disconnectModelCredentialRequestSchema.safeParse(body).success;
    case MODEL_ACCESS_API_PATHS.getCredentialBalance:
      return getCredentialBalanceRequestSchema.safeParse(body).success;
    case MODEL_ACCESS_API_PATHS.reportQuota:
      return reportQuotaRequestSchema.safeParse(body).success;
    case MODEL_ACCESS_API_PATHS.clearQuota:
      return clearQuotaRequestSchema.safeParse(body).success;
    case MODEL_ACCESS_API_PATHS.signIn:
      return startCodingPlanSignInRequestSchema.safeParse(body).success;
    default:
      return false;
  }
}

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

async function handleLocalOwnerModelAccessRoute(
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
    const result = await callProtoModelAccessRoute(client.rpc, path, payload, context.signal);
    return Response.json(result, { status: 200 });
  } catch (error) {
    return mapModelAccessErrorToHttpResponse(error);
  } finally {
    client.close();
  }
}

const MODEL_ACCESS_LOCAL_OWNER_ROUTES: readonly string[] = Object.values(MODEL_ACCESS_API_PATHS);
const REMOVED_LEGACY_MODEL_ROUTES: readonly string[] = [
  "/api/models/credentials/upsert",
  "/api/models/credentials/delete",
];

/**
 * Register SIGO-848 Model Access Protobuf routes onto the shared proto test-helper registry
 * (see `docs/agents/proto-test-helpers.md`).
 */
export function registerProtoModelAccessRoutes(registry: ProtoBackendRegistry): void {
  for (const route of MODEL_ACCESS_LOCAL_OWNER_ROUTES) {
    registry.registerLocalOwnerRoute(route, (context, body) =>
      handleLocalOwnerModelAccessRoute(route, context, body),
    );
  }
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
