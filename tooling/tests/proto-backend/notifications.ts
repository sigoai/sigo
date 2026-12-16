import {
  callProtoNotificationsChannelRoute,
  isProtoNotificationsPath,
} from "../../../contexts/notifications/src/client/proto-notifications.ts";
import type { Session } from "../../../packages/secure-channel/src/index.ts";
import { createDevice, openTestChannel, type EnvironmentTarget } from "../environment-client.ts";
import { connectProtoLocalDaemon } from "./local-client.ts";
import type { ProtoBackendRegistry } from "./registry.ts";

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

/**
 * Call a `NotificationsService` HTTP-mapped route (`/api/push/register`, `/api/inbox/open`,
 * `/api/handoff/focus`, `/api/handoff/presence`) over an established mux `Session` and return a
 * Web `Response` matching the Host daemon HTTP contract.
 */
export async function callProtoNotificationsAsResponse(
  session: Session,
  path: string,
  body: unknown,
  signal?: AbortSignal,
): Promise<Response> {
  const reply = await callProtoNotificationsChannelRoute(session, path, body, signal);
  if (!reply) {
    return Response.json({ error: "not_found" }, { status: 404 });
  }
  return Response.json(reply.body ?? {}, { status: reply.status });
}

export { isProtoNotificationsPath };

const NOTIFICATIONS_PATHS = [
  "/api/push/register",
  "/api/inbox/open",
  "/api/handoff/focus",
  "/api/handoff/presence",
] as const;

/**
 * Register SIGO-862 Push notification & Desktop handoff routes for both Local owner and Trusted
 * Relay devices onto the shared proto test-helper registry (see `docs/agents/proto-test-helpers.md`).
 */
export function registerProtoNotificationsRoutes(registry: ProtoBackendRegistry): void {
  for (const path of NOTIFICATIONS_PATHS) {
    registry.registerLocalOwnerRoute(path, async (context, body) => {
      const client = await connectProtoLocalDaemon(context.stateDirectory);
      try {
        return await callProtoNotificationsAsResponse(client.session, path, body, context.signal);
      } finally {
        client.close();
      }
    });

    registry.registerDeviceRequestHandler(
      path,
      async (target, routePath, body, existingSession) => {
        const envTarget = target as EnvironmentTarget;
        const provided = isSession(existingSession) ? existingSession : undefined;
        if (!provided) {
          const temporary = await openTestChannel(envTarget, await createDevice());
          try {
            const response = await callProtoNotificationsAsResponse(
              temporary.session,
              routePath,
              body,
              AbortSignal.timeout(15_000),
            );
            return {
              status: response.status,
              body: await response.json().catch(() => undefined),
              session: undefined,
            };
          } finally {
            temporary.session.close();
          }
        }
        const response = await callProtoNotificationsAsResponse(
          provided,
          routePath,
          body,
          AbortSignal.timeout(15_000),
        );
        return {
          status: response.status,
          body: await response.json().catch(() => undefined),
          session: provided,
        };
      },
    );
  }
}
