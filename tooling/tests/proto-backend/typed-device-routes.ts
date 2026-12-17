import { createDaemonRpcClient } from "../../../packages/daemon-protocol/src/index.ts";
import type { Session } from "../../../packages/secure-channel/src/index.ts";
import { createDevice, openTestChannel, type EnvironmentTarget } from "../environment-client.ts";
import type { ProtoBackendRegistry } from "./registry.ts";
import { callTypedRoute, type TypedRoute, type TypedRouteError } from "./typed-routes.ts";

// Apart from typed-routes.ts, because environment-client.ts imports the registry that those routes fill.

export function isTestSession(value: unknown): value is Session {
  return (
    typeof value === "object" &&
    value !== null &&
    "openStream" in value &&
    typeof value.openStream === "function" &&
    "close" in value &&
    typeof value.close === "function"
  );
}

/** Register the same calls for a Trusted device: on its open channel, or on a new temporary one. */
export function registerTypedDeviceRoutes(
  registry: ProtoBackendRegistry,
  routes: Readonly<Record<string, TypedRoute>>,
  toErrorResponse: TypedRouteError,
): void {
  async function handle(route: TypedRoute, session: Session, body: unknown) {
    const rpc = createDaemonRpcClient(session, { acceptServerStreams: false });
    try {
      const signal = AbortSignal.timeout(15_000);
      const response = await callTypedRoute(rpc, route, body, toErrorResponse, signal);
      const reply: unknown = await response.json();
      return { status: response.status, body: reply };
    } finally {
      rpc.dispose();
    }
  }
  for (const [path, route] of Object.entries(routes))
    registry.registerDeviceRequestHandler(path, async (target, _path, body, existing) => {
      if (isTestSession(existing))
        return { ...(await handle(route, existing, body)), session: existing };
      const opened = await openTestChannel(target as EnvironmentTarget, await createDevice());
      try {
        return { ...(await handle(route, opened.session, body)), session: undefined };
      } finally {
        opened.session.close();
      }
    });
}
