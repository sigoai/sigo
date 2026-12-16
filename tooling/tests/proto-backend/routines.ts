import {
  checkConditions,
  claimProposalWebhookUrl,
  createRoutine,
  deleteRoutine,
  getRoutine,
  ingestSealedWebhook,
  listRoutines,
  runRoutineNow,
  setBotRoutineMute,
  toggleRoutine,
  updateRoutine,
} from "../../../contexts/routines/src/client.ts";
import {
  checkConditionsRequestSchema,
  claimProposalWebhookUrlRequestSchema,
  createRoutineRequestSchema,
  deleteRoutineRequestSchema,
  getRoutineRequestSchema,
  ingestSealedWebhookRequestSchema,
  listRoutinesRequestSchema,
  runRoutineNowRequestSchema,
  setBotRoutineMuteRequestSchema,
  toggleRoutineRequestSchema,
  updateRoutineRequestSchema,
} from "../../../contexts/routines/src/contract.ts";
import {
  INVALID_REQUEST_DOMAIN_CODE,
  INVALID_SCHEDULE_DOMAIN_CODE,
  isDaemonRpcError,
  PROPOSAL_NOT_FOUND_DOMAIN_CODE,
  ROUTINE_NOT_FOUND_DOMAIN_CODE,
  RUNTIME_UNAVAILABLE_DOMAIN_CODE,
  StatusCode,
  VERSION_CONFLICT_DOMAIN_CODE,
} from "../../../packages/daemon-protocol/src/index.ts";
import type { ProtoBackendRegistry } from "./registry.ts";
import { registerTypedRoutes, typedRoute } from "./typed-routes.ts";

function mapRoutineErrorToHttpResponse(error: unknown): Response {
  if (isDaemonRpcError(error)) {
    if (
      error.domainCode === ROUTINE_NOT_FOUND_DOMAIN_CODE ||
      error.domainCode === PROPOSAL_NOT_FOUND_DOMAIN_CODE ||
      error.status === StatusCode.NOT_FOUND
    ) {
      return Response.json(
        { error: error.domainCode || ROUTINE_NOT_FOUND_DOMAIN_CODE },
        { status: 404 },
      );
    }
    if (
      error.domainCode === VERSION_CONFLICT_DOMAIN_CODE ||
      error.status === StatusCode.FAILED_PRECONDITION
    ) {
      return Response.json({ error: VERSION_CONFLICT_DOMAIN_CODE }, { status: 409 });
    }
    if (
      error.domainCode === INVALID_SCHEDULE_DOMAIN_CODE ||
      error.domainCode === INVALID_REQUEST_DOMAIN_CODE ||
      error.status === StatusCode.INVALID_ARGUMENT
    ) {
      return Response.json(
        { error: error.domainCode || INVALID_REQUEST_DOMAIN_CODE },
        { status: 400 },
      );
    }
    if (
      error.domainCode === RUNTIME_UNAVAILABLE_DOMAIN_CODE ||
      error.status === StatusCode.UNAVAILABLE
    ) {
      return Response.json({ error: RUNTIME_UNAVAILABLE_DOMAIN_CODE }, { status: 503 });
    }
    if (error.status === StatusCode.PERMISSION_DENIED) {
      return Response.json({ error: "permission_denied" }, { status: 403 });
    }
    return Response.json({ error: error.domainCode || "rpc_error" }, { status: 500 });
  }

  return Response.json({ error: RUNTIME_UNAVAILABLE_DOMAIN_CODE }, { status: 503 });
}

const ROUTINE_ROUTES = {
  "/api/routines": typedRoute(listRoutinesRequestSchema, listRoutines),
  "/api/routines/get": typedRoute(getRoutineRequestSchema, getRoutine),
  "/api/routines/create": typedRoute(createRoutineRequestSchema, createRoutine),
  "/api/routines/update": typedRoute(updateRoutineRequestSchema, updateRoutine),
  "/api/routines/toggle": typedRoute(toggleRoutineRequestSchema, toggleRoutine),
  "/api/routines/delete": typedRoute(deleteRoutineRequestSchema, deleteRoutine),
  "/api/routines/run-now": typedRoute(runRoutineNowRequestSchema, runRoutineNow),
  "/api/routines/check-conditions": typedRoute(checkConditionsRequestSchema, checkConditions),
  "/api/routines/webhook/ingest": typedRoute(ingestSealedWebhookRequestSchema, ingestSealedWebhook),
  "/api/routines/notifications/mute": typedRoute(setBotRoutineMuteRequestSchema, setBotRoutineMute),
  "/api/routines/proposals/claim-url": typedRoute(
    claimProposalWebhookUrlRequestSchema,
    claimProposalWebhookUrl,
  ),
};

/**
 * Register SIGO-850 Routines Protobuf routes onto the shared proto test-helper registry
 * (see `docs/agents/proto-test-helpers.md`).
 */
export function registerProtoRoutineRoutes(registry: ProtoBackendRegistry): void {
  registerTypedRoutes(registry, ROUTINE_ROUTES, mapRoutineErrorToHttpResponse);
}
