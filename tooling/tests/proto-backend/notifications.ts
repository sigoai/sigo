import { z } from "zod";

import {
  openInboxFromPush,
  registerPush,
  reportHandoffFocus,
  reportHandoffPresence,
} from "../../../contexts/notifications/src/client.ts";
import {
  inboxTargetSchema,
  pushRegistrationForGatewaySchema,
} from "../../../contexts/notifications/src/contract.ts";
import {
  handoffFocusSchema,
  handoffPresenceSchema,
} from "../../../contexts/terminals/src/contract.ts";
import {
  DaemonRpcError,
  INVALID_REQUEST_DOMAIN_CODE,
  isDaemonRpcError,
  StatusCode,
  type DaemonRpcClient,
} from "../../../packages/daemon-protocol/src/index.ts";
import type { ProtoBackendRegistry } from "./registry.ts";
import { NOTIFICATIONS_PATHS } from "./test-paths.ts";
import { registerTypedDeviceRoutes } from "./typed-device-routes.ts";
import {
  callTypedRoute,
  registerTypedRoutes,
  typedRoute,
  type TypedRoute,
} from "./typed-routes.ts";

const STATUS_REPLY: ReadonlyMap<StatusCode, readonly [number, string]> = new Map([
  [StatusCode.INVALID_ARGUMENT, [400, INVALID_REQUEST_DOMAIN_CODE]],
  [StatusCode.UNAUTHENTICATED, [401, "session_required"]],
  [StatusCode.PERMISSION_DENIED, [403, "permission_denied"]],
  [StatusCode.NOT_FOUND, [404, "not_found"]],
]);

function notificationsErrorResponse(error: unknown): Response {
  const reply = isDaemonRpcError(error) && STATUS_REPLY.get(error.status);
  if (!reply) throw error;
  return Response.json({ error: error.domainCode || reply[1] }, { status: reply[0] });
}

/**
 * Handoff reports belong to the Local owner. A bad body still reaches the Host daemon with an empty
 * target, so a Trusted device reads 403 owner_only and only the Local owner learns that the body is
 * invalid.
 */
function handoffRoute<T>(
  schema: z.ZodType<T>,
  run: (rpc: DaemonRpcClient, input: T, signal?: AbortSignal) => Promise<void>,
): TypedRoute {
  return typedRoute(z.unknown(), async (rpc, body, signal) => {
    const input = schema.safeParse(body);
    if (!input.success) {
      await reportHandoffFocus(rpc, { terminal: { coreId: "", address: "" }, since: 0 }, signal);
      throw new DaemonRpcError(StatusCode.INVALID_ARGUMENT, INVALID_REQUEST_DOMAIN_CODE, "");
    }
    await run(rpc, input.data, signal);
    return { reported: true };
  });
}

const NOTIFICATIONS_ROUTES: Readonly<Record<string, TypedRoute>> = {
  [NOTIFICATIONS_PATHS.pushRegister]: typedRoute(
    pushRegistrationForGatewaySchema,
    async (rpc, input, signal) => {
      await registerPush(rpc, input, signal);
      return { registered: true };
    },
  ),
  [NOTIFICATIONS_PATHS.inboxOpen]: typedRoute(inboxTargetSchema, openInboxFromPush),
  [NOTIFICATIONS_PATHS.handoffFocus]: handoffRoute(handoffFocusSchema, reportHandoffFocus),
  [NOTIFICATIONS_PATHS.handoffPresence]: handoffRoute(handoffPresenceSchema, reportHandoffPresence),
};

/** Answer one path-style push, Inbox open, or Handoff call; undefined for any other path. */
export async function callProtoNotificationsRoute(
  rpc: DaemonRpcClient,
  path: string,
  body: unknown,
  signal?: AbortSignal,
): Promise<Response | undefined> {
  const route = NOTIFICATIONS_ROUTES[path];
  return route && callTypedRoute(rpc, route, body, notificationsErrorResponse, signal);
}

/**
 * Register the push and Handoff calls for the Local owner and Trusted devices (see
 * `docs/agents/proto-test-helpers.md`).
 */
export function registerProtoNotificationsRoutes(registry: ProtoBackendRegistry): void {
  registerTypedRoutes(registry, NOTIFICATIONS_ROUTES, notificationsErrorResponse);
  registerTypedDeviceRoutes(registry, NOTIFICATIONS_ROUTES, notificationsErrorResponse);
}
