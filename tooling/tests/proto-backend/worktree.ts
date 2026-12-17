import {
  worktreeCatalogRequestSchema,
  worktreeEnterRequestSchema,
} from "../../../contexts/environment/src/contract.ts";
import {
  enterWorktree,
  getAgentAvailability,
  getWorktreeCatalog,
} from "../../../contexts/layout/src/client.ts";
import { agentAvailabilityTargetSchema } from "../../../contexts/layout/src/contract.ts";
import { getAgentLimits } from "../../../contexts/model-access/src/client.ts";
import { agentLimitsRequestSchema } from "../../../contexts/model-access/src/contract.ts";
import { removeScratch, summonScratch } from "../../../contexts/terminals/src/client.ts";
import {
  scratchReferenceRequestSchema,
  scratchSummonRequestSchema,
} from "../../../contexts/terminals/src/contract.ts";
import {
  createDaemonRpcClient,
  isDaemonRpcError,
  StatusCode,
  type DaemonRpcClient,
} from "../../../packages/daemon-protocol/src/index.ts";
import type { Session } from "../../../packages/secure-channel/src/index.ts";
import { createDevice, openTestChannel, type EnvironmentTarget } from "../environment-client.ts";
import { connectProtoLocalDaemon } from "./local-client.ts";
import type { ProtoBackendRegistry, ProtoLocalOwnerContext } from "./registry.ts";
import {
  WORKTREE_CATALOG_PATH,
  WORKTREE_ENTER_PATH,
  AGENT_AVAILABILITY_PATH,
  AGENT_LIMITS_PATH,
  SCRATCH_SUMMON_PATH,
  SCRATCH_REMOVE_PATH,
} from "./test-paths.ts";
import { typedRoute, type TypedRoute } from "./typed-routes.ts";

const WORKTREE_ROUTES: Readonly<Record<string, TypedRoute>> = {
  [WORKTREE_CATALOG_PATH]: typedRoute(worktreeCatalogRequestSchema, getWorktreeCatalog),
  [WORKTREE_ENTER_PATH]: typedRoute(worktreeEnterRequestSchema, enterWorktree),
  [AGENT_AVAILABILITY_PATH]: typedRoute(agentAvailabilityTargetSchema, (rpc, { coreId }, signal) =>
    getAgentAvailability(rpc, coreId, signal),
  ),
  [AGENT_LIMITS_PATH]: typedRoute(
    agentLimitsRequestSchema,
    (rpc, { coreId, agents = [] }, signal) => getAgentLimits(rpc, { coreId, agents }, signal),
  ),
  [SCRATCH_SUMMON_PATH]: typedRoute(scratchSummonRequestSchema, (rpc, input, signal) =>
    summonScratch(
      rpc,
      "target" in input ? input.target : { kind: "terminal", reference: input.reference },
      signal,
    ),
  ),
  [SCRATCH_REMOVE_PATH]: typedRoute(
    scratchReferenceRequestSchema,
    async (rpc, { reference }, signal) => {
      await removeScratch(rpc, reference, signal);
      return { removed: true };
    },
  ),
};

const DOMAIN_CODE_HTTP_STATUS: Readonly<Record<string, number>> = {
  invalid_request: 400,
  session_required: 401,
  invalid_proof: 403,
  control_denied: 403,
  outside_root: 403,
  core_unavailable: 404,
  terminal_unavailable: 404,
  worktree_source_changed: 422,
  invalid_worktree: 422,
  invalid_branch: 422,
  worktree_exists: 422,
  worktree_state_changed: 422,
  worktree_failed: 422,
  worktree_catalog_unavailable: 503,
  worktree_spawn_failed: 503,
  worktree_open_failed: 503,
  layout_unavailable: 503,
  agent_availability_unknown: 503,
  agent_limits_unknown: 503,
  outcome_unknown: 504,
};

const DEFAULT_ERROR: Readonly<Record<string, string>> = {
  [WORKTREE_CATALOG_PATH]: "worktree_catalog_unavailable",
  [WORKTREE_ENTER_PATH]: "worktree_open_failed",
  [AGENT_AVAILABILITY_PATH]: "agent_availability_unknown",
  [AGENT_LIMITS_PATH]: "agent_limits_unknown",
};

interface WorktreeReply {
  readonly status: number;
  readonly body: object;
}

function mapWorktreeRpcError(path: string, error: unknown): WorktreeReply {
  const fallback = DEFAULT_ERROR[path] ?? "core_unavailable";
  if (!isDaemonRpcError(error)) return { status: 503, body: { error: fallback } };
  const code = error.domainCode || fallback;
  if (code === "outcome_unknown" || error.status === StatusCode.DEADLINE_EXCEEDED)
    return { status: 504, body: { error: "outcome_unknown", outcomeUnknown: true } };
  const mapped = DOMAIN_CODE_HTTP_STATUS[code];
  if (mapped !== undefined) return { status: mapped, body: { error: code } };
  switch (error.status) {
    case StatusCode.INVALID_ARGUMENT:
      return { status: 400, body: { error: code } };
    case StatusCode.UNAUTHENTICATED:
      return { status: 401, body: { error: "session_required" } };
    case StatusCode.PERMISSION_DENIED:
      return { status: 403, body: { error: code } };
    case StatusCode.NOT_FOUND:
      return { status: 404, body: { error: code } };
    case StatusCode.FAILED_PRECONDITION:
      return { status: 422, body: { error: code } };
    default:
      return { status: 503, body: { error: code } };
  }
}

async function callWorktreeRoute(
  rpc: DaemonRpcClient,
  path: string,
  body: unknown,
  signal?: AbortSignal,
): Promise<WorktreeReply> {
  const route = WORKTREE_ROUTES[path];
  if (!route) return { status: 404, body: { error: "not_found" } };
  const call = route(body);
  if (!call) return { status: 400, body: { error: "invalid_request" } };
  try {
    return { status: 200, body: await call(rpc, signal) };
  } catch (error) {
    return mapWorktreeRpcError(path, error);
  }
}

function isSession(value: unknown): value is Session {
  return (
    typeof value === "object" &&
    value !== null &&
    "openStream" in value &&
    typeof value.openStream === "function" &&
    "close" in value &&
    typeof value.close === "function"
  );
}

async function handleLocalOwnerWorktreeRoute(
  path: string,
  context: ProtoLocalOwnerContext,
  body: unknown,
): Promise<Response> {
  const client = await connectProtoLocalDaemon(context.stateDirectory);
  try {
    const reply = await callWorktreeRoute(client.rpc, path, body, context.signal);
    return Response.json(reply.body, { status: reply.status });
  } finally {
    client.close();
  }
}

async function handleDeviceWorktreeRoute(
  target: unknown,
  path: string,
  body: unknown,
  existingSession?: unknown,
): Promise<{ status: number; body: unknown; session: unknown }> {
  const provided = isSession(existingSession) ? existingSession : undefined;
  if (!provided) {
    const temporary = await openTestChannel(target as EnvironmentTarget, await createDevice());
    const rpc = createDaemonRpcClient(temporary.session, { acceptServerStreams: false });
    try {
      const reply = await callWorktreeRoute(rpc, path, body);
      return { status: reply.status, body: reply.body, session: undefined };
    } finally {
      rpc.dispose();
      temporary.session.close();
    }
  }
  const rpc = createDaemonRpcClient(provided, { acceptServerStreams: false });
  try {
    const reply = await callWorktreeRoute(rpc, path, body);
    return { status: reply.status, body: reply.body, session: provided };
  } finally {
    rpc.dispose();
  }
}

/**
 * Register SIGO-843 Worktree catalog/entry, Scratch summon/remove, Agent availability,
 * and local Agent limits Protobuf routes onto the shared proto test-helper registry.
 */
export function registerProtoWorktreeRoutes(registry: ProtoBackendRegistry): void {
  for (const path of Object.keys(WORKTREE_ROUTES)) {
    registry.registerLocalOwnerRoute(path, (context, body) =>
      handleLocalOwnerWorktreeRoute(path, context, body),
    );
    registry.registerDeviceRequestHandler(path, (target, reqPath, body, session) =>
      handleDeviceWorktreeRoute(target, reqPath, body, session),
    );
  }
}
