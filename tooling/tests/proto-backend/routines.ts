import {
  callProtoRoutineRoute,
  ProtoRoutineRpcError,
} from "../../../contexts/routines/src/client/proto-routines.ts";
import {
  checkConditionsRequestSchema,
  claimProposalWebhookUrlRequestSchema,
  createRoutineRequestSchema,
  deleteRoutineRequestSchema,
  getRoutineRequestSchema,
  ingestSealedWebhookRequestSchema,
  listRoutinesRequestSchema,
  ROUTINE_API_PATHS,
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
import { connectProtoLocalDaemon } from "./local-client.ts";
import type { ProtoBackendRegistry, ProtoLocalOwnerContext } from "./registry.ts";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function mapRoutineErrorToHttpResponse(error: unknown): Response {
  const rpcErr =
    error instanceof ProtoRoutineRpcError
      ? { status: error.status, domainCode: error.domainCode }
      : isDaemonRpcError(error)
        ? { status: error.status, domainCode: error.domainCode }
        : undefined;

  if (rpcErr) {
    if (
      rpcErr.domainCode === ROUTINE_NOT_FOUND_DOMAIN_CODE ||
      rpcErr.domainCode === PROPOSAL_NOT_FOUND_DOMAIN_CODE ||
      rpcErr.status === StatusCode.NOT_FOUND
    ) {
      return Response.json(
        { error: rpcErr.domainCode || ROUTINE_NOT_FOUND_DOMAIN_CODE },
        { status: 404 },
      );
    }
    if (
      rpcErr.domainCode === VERSION_CONFLICT_DOMAIN_CODE ||
      rpcErr.status === StatusCode.FAILED_PRECONDITION
    ) {
      return Response.json({ error: VERSION_CONFLICT_DOMAIN_CODE }, { status: 409 });
    }
    if (
      rpcErr.domainCode === INVALID_SCHEDULE_DOMAIN_CODE ||
      rpcErr.domainCode === INVALID_REQUEST_DOMAIN_CODE ||
      rpcErr.status === StatusCode.INVALID_ARGUMENT
    ) {
      return Response.json(
        { error: rpcErr.domainCode || INVALID_REQUEST_DOMAIN_CODE },
        { status: 400 },
      );
    }
    if (
      rpcErr.domainCode === RUNTIME_UNAVAILABLE_DOMAIN_CODE ||
      rpcErr.status === StatusCode.UNAVAILABLE
    ) {
      return Response.json({ error: RUNTIME_UNAVAILABLE_DOMAIN_CODE }, { status: 503 });
    }
    if (rpcErr.status === StatusCode.PERMISSION_DENIED) {
      return Response.json({ error: "permission_denied" }, { status: 403 });
    }
    return Response.json({ error: rpcErr.domainCode || "rpc_error" }, { status: 500 });
  }

  return Response.json({ error: RUNTIME_UNAVAILABLE_DOMAIN_CODE }, { status: 503 });
}

function validateRouteInput(path: string, body: Record<string, unknown>): boolean {
  if (path === ROUTINE_API_PATHS.list) return listRoutinesRequestSchema.safeParse(body).success;
  if (path === ROUTINE_API_PATHS.get) return getRoutineRequestSchema.safeParse(body).success;
  if (path === ROUTINE_API_PATHS.create) return createRoutineRequestSchema.safeParse(body).success;
  if (path === ROUTINE_API_PATHS.update) return updateRoutineRequestSchema.safeParse(body).success;
  if (path === ROUTINE_API_PATHS.toggle) return toggleRoutineRequestSchema.safeParse(body).success;
  if (path === ROUTINE_API_PATHS.remove) return deleteRoutineRequestSchema.safeParse(body).success;
  if (path === ROUTINE_API_PATHS.runNow) return runRoutineNowRequestSchema.safeParse(body).success;
  if (path === ROUTINE_API_PATHS.checkConditions) {
    return checkConditionsRequestSchema.safeParse(body).success;
  }
  if (path === ROUTINE_API_PATHS.ingestWebhook) {
    return ingestSealedWebhookRequestSchema.safeParse(body).success;
  }
  if (path === ROUTINE_API_PATHS.setMute) {
    return setBotRoutineMuteRequestSchema.safeParse(body).success;
  }
  if (path === ROUTINE_API_PATHS.claimProposalUrl) {
    return claimProposalWebhookUrlRequestSchema.safeParse(body).success;
  }
  return false;
}

async function handleLocalOwnerRoutineRoute(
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
    const result = await callProtoRoutineRoute(client.rpc, path, payload, context.signal);
    return Response.json(result, { status: 200 });
  } catch (error) {
    return mapRoutineErrorToHttpResponse(error);
  } finally {
    client.close();
  }
}

const ROUTINE_LOCAL_OWNER_ROUTES: readonly string[] = [
  ROUTINE_API_PATHS.list,
  ROUTINE_API_PATHS.get,
  ROUTINE_API_PATHS.create,
  ROUTINE_API_PATHS.update,
  ROUTINE_API_PATHS.toggle,
  ROUTINE_API_PATHS.remove,
  ROUTINE_API_PATHS.runNow,
  ROUTINE_API_PATHS.checkConditions,
  ROUTINE_API_PATHS.ingestWebhook,
  ROUTINE_API_PATHS.setMute,
  ROUTINE_API_PATHS.claimProposalUrl,
];

/**
 * Register SIGO-850 Routines Protobuf routes onto the shared proto test-helper registry
 * (see `docs/agents/proto-test-helpers.md`).
 */
export function registerProtoRoutineRoutes(registry: ProtoBackendRegistry): void {
  for (const route of ROUTINE_LOCAL_OWNER_ROUTES) {
    registry.registerLocalOwnerRoute(route, (context, body) =>
      handleLocalOwnerRoutineRoute(route, context, body),
    );
  }
}
