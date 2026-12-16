import {
  callProtoBotRoute,
  mapProtoBotErrorToHttpReply,
  PROTO_BOT_SNAPSHOT_PATHS,
} from "../../../contexts/bots/src/client/proto-bots.ts";
import {
  BOT_API_PATHS,
  exportBotMigrationRequestSchema,
  importBotMigrationRequestSchema,
} from "../../../contexts/bots/src/contract.ts";
import {
  createDaemonRpcClient,
  INVALID_REQUEST_DOMAIN_CODE,
} from "../../../packages/daemon-protocol/src/index.ts";
import type { Session } from "../../../packages/secure-channel/src/index.ts";
import { createDevice, openTestChannel, type EnvironmentTarget } from "../environment-client.ts";
import { connectProtoLocalDaemon } from "./local-client.ts";
import type { ProtoBackendRegistry, ProtoLocalOwnerContext } from "./registry.ts";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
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

function validateSnapshotRouteInput(path: string, body: Record<string, unknown>): boolean {
  if (path === BOT_API_PATHS.snapshotKey || path === BOT_API_PATHS.publishSnapshots) {
    return true;
  }
  if (path === BOT_API_PATHS.exportMigration) {
    return exportBotMigrationRequestSchema.safeParse(body).success;
  }
  if (path === BOT_API_PATHS.importMigration) {
    return importBotMigrationRequestSchema.safeParse(body).success;
  }
  return false;
}

async function handleLocalOwnerBotSnapshotRoute(
  path: string,
  context: ProtoLocalOwnerContext,
  body: unknown,
): Promise<Response> {
  const payload = body === undefined ? {} : body;
  if (!isRecord(payload) || !validateSnapshotRouteInput(path, payload)) {
    return Response.json({ error: INVALID_REQUEST_DOMAIN_CODE }, { status: 400 });
  }
  const client = await connectProtoLocalDaemon(context.stateDirectory);
  try {
    const result = await callProtoBotRoute(client.rpc, path, payload, context.signal);
    return Response.json(result, { status: 200 });
  } catch (error) {
    const reply = mapProtoBotErrorToHttpReply(error);
    return Response.json(reply.body, { status: reply.status });
  } finally {
    client.close();
  }
}

async function dispatchBotSnapshotRouteOnSession(
  session: Session,
  path: string,
  body: unknown,
  signal?: AbortSignal,
): Promise<{ status: number; body: unknown }> {
  const payload = body === undefined ? {} : body;
  if (!isRecord(payload) || !validateSnapshotRouteInput(path, payload)) {
    return { status: 400, body: { error: INVALID_REQUEST_DOMAIN_CODE } };
  }
  const rpc = createDaemonRpcClient(session, { acceptServerStreams: false });
  try {
    const result = await callProtoBotRoute(rpc, path, payload, signal);
    return { status: 200, body: result };
  } catch (error) {
    return mapProtoBotErrorToHttpReply(error);
  } finally {
    rpc.dispose();
  }
}

/**
 * Register Bot snapshot & migration Protobuf routes (`BotSnapshotsService`) onto the shared
 * proto test-helper registry (see `docs/agents/proto-test-helpers.md`).
 */
export function registerProtoBotSnapshotRoutes(registry: ProtoBackendRegistry): void {
  for (const route of PROTO_BOT_SNAPSHOT_PATHS) {
    registry.registerLocalOwnerRoute(route, (context, body) =>
      handleLocalOwnerBotSnapshotRoute(route, context, body),
    );
    registry.registerDeviceRequestHandler(
      route,
      async (target, routePath, body, existingSession) => {
        const envTarget = target as EnvironmentTarget;
        const provided = isSession(existingSession) ? existingSession : undefined;
        if (!provided) {
          const temporary = await openTestChannel(envTarget, await createDevice());
          try {
            const reply = await dispatchBotSnapshotRouteOnSession(
              temporary.session,
              routePath,
              body,
              AbortSignal.timeout(15_000),
            );
            return { status: reply.status, body: reply.body, session: undefined };
          } finally {
            temporary.session.close();
          }
        }
        const reply = await dispatchBotSnapshotRouteOnSession(
          provided,
          routePath,
          body,
          AbortSignal.timeout(15_000),
        );
        return { status: reply.status, body: reply.body, session: provided };
      },
    );
  }
}
