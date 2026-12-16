import { callProtoAccessOrCatalogRoute } from "../../../contexts/environment/src/client/proto-access.ts";
import { callProtoCoreManagementRoute } from "../../../contexts/environment/src/client/proto-core.ts";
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
import { connectProtoLocalDaemon } from "./local-client.ts";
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
 * Register SIGO-840 Local-owner Environment, Account link, Core management, and Host daemon status
 * routes onto the shared proto test-helper registry (see `docs/agents/proto-test-helpers.md`).
 */
export function registerProtoCoreOwnerRoutes(registry: ProtoBackendRegistry): void {
  for (const routePath of CORE_OWNER_ROUTES) {
    registry.registerLocalOwnerRoute(routePath, async (context, body) => {
      const { session, close } = await connectProtoLocalDaemon(context.stateDirectory);
      try {
        const signal = context.signal ?? AbortSignal.timeout(10_000);
        const reply =
          (await callProtoCoreManagementRoute(session, routePath, body ?? {}, signal)) ??
          (await callProtoAccessOrCatalogRoute(session, routePath, body ?? {}, signal));
        if (!reply) throw new Error(`No typed RPC serves ${routePath}.`);
        return Response.json(reply.body ?? {}, { status: reply.status });
      } finally {
        close();
      }
    });
  }
}
