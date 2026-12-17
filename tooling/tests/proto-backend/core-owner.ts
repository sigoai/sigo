import { z } from "zod";

import {
  getAccountLinkStatus,
  getCoreLog,
  getCoreState,
  getHostDaemonStatus,
  getLocalEnvironment,
  linkAccount,
  reportCorePower,
  selectCore,
} from "../../../contexts/environment/src/client/core-management.ts";
import { mapProtoAccessError } from "../../../contexts/environment/src/client/proto-access.ts";
import {
  accountLinkRequestSchema,
  corePowerEventSchema,
  coreSelectRequestSchema,
} from "../../../contexts/environment/src/contract.ts";
import type { ProtoBackendRegistry } from "./registry.ts";
import {
  CORE_STATE_PATH,
  CORE_SELECT_PATH,
  CORE_LOG_PATH,
  CORE_POWER_PATH,
  HOST_DAEMON_STATUS_PATH,
  LOCAL_ENVIRONMENT_PATH,
  ACCOUNT_LINK_PATH,
  ACCOUNT_LINK_STATUS_PATH,
} from "./test-paths.ts";
import { registerTypedRoutes, typedRoute, type TypedRoute } from "./typed-routes.ts";

const anyBody = z.unknown();

/** Path-style names that specs use for Local owner calls; no product client sends them. */
export const CORE_OWNER_ROUTES: Readonly<Record<string, TypedRoute>> = {
  [LOCAL_ENVIRONMENT_PATH]: typedRoute(anyBody, (rpc, _body, signal) =>
    getLocalEnvironment(rpc, signal),
  ),
  [ACCOUNT_LINK_STATUS_PATH]: typedRoute(anyBody, (rpc, _body, signal) =>
    getAccountLinkStatus(rpc, signal),
  ),
  [ACCOUNT_LINK_PATH]: typedRoute(accountLinkRequestSchema, linkAccount),
  [CORE_STATE_PATH]: typedRoute(anyBody, (rpc, _body, signal) => getCoreState(rpc, signal)),
  [CORE_SELECT_PATH]: typedRoute(coreSelectRequestSchema, async (rpc, { socket }, signal) => ({
    outcome: await selectCore(rpc, socket, signal),
  })),
  [CORE_LOG_PATH]: typedRoute(anyBody, async (rpc, _body, signal) => ({
    entries: await getCoreLog(rpc, signal),
  })),
  [CORE_POWER_PATH]: typedRoute(corePowerEventSchema, reportCorePower),
  [HOST_DAEMON_STATUS_PATH]: typedRoute(anyBody, (rpc, _body, signal) =>
    getHostDaemonStatus(rpc, signal),
  ),
};

export function coreOwnerErrorResponse(error: unknown): Response {
  const reply = mapProtoAccessError(error);
  return Response.json(reply.body ?? {}, { status: reply.status });
}

/**
 * Register SIGO-840 Local-owner Environment, Account link, Core management, and Host daemon status
 * routes onto the shared proto test-helper registry (see `docs/agents/proto-test-helpers.md`).
 */
export function registerProtoCoreOwnerRoutes(registry: ProtoBackendRegistry): void {
  registerTypedRoutes(registry, CORE_OWNER_ROUTES, coreOwnerErrorResponse);
}
