import { dispatchProtoOwnerRoute } from "../../../apps/desktop/src/proto-core-routes.ts";
import { DesktopUnixDaemonConnection } from "../../../apps/desktop/src/unix-daemon-connection.ts";
import {
  ACCOUNT_LINK_PATH,
  ACCOUNT_LINK_STATUS_PATH,
  CORE_LOG_PATH,
  CORE_POWER_PATH,
  CORE_SELECT_PATH,
  CORE_STATE_PATH,
  HOST_DAEMON_STATUS_PATH,
  LOCAL_ENVIRONMENT_PATH,
} from "../../../contexts/environment/src/contract.ts";
import type { ProtoBackendRegistry } from "./registry.ts";

const CORE_OWNER_ROUTES = [
  LOCAL_ENVIRONMENT_PATH,
  ACCOUNT_LINK_STATUS_PATH,
  ACCOUNT_LINK_PATH,
  CORE_STATE_PATH,
  CORE_SELECT_PATH,
  CORE_LOG_PATH,
  CORE_POWER_PATH,
  HOST_DAEMON_STATUS_PATH,
] as const;

/**
 * Register SIGO-840 Local-owner Environment, Account link, Core management, and Companion status
 * routes onto the shared proto test-helper registry (see `docs/agents/proto-test-helpers.md`).
 */
export function registerProtoCoreOwnerRoutes(registry: ProtoBackendRegistry): void {
  for (const routePath of CORE_OWNER_ROUTES) {
    registry.registerLocalOwnerRoute(routePath, async (context, body) => {
      const connection = new DesktopUnixDaemonConnection({
        stateDirectory: context.stateDirectory,
        appVersion: "0.1.0",
      });
      try {
        const signal = context.signal ?? AbortSignal.timeout(10_000);
        const encoded =
          body === undefined ? undefined : new TextEncoder().encode(JSON.stringify(body));
        const reply = await dispatchProtoOwnerRoute(
          connection,
          {
            method: "POST",
            path: routePath,
            ...(encoded && { body: encoded }),
            signal,
          },
          () => false,
        );
        return reply ?? Response.json({ error: "not_found" }, { status: 404 });
      } finally {
        connection.close();
      }
    });
  }
}
