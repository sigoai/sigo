import {
  callProtoSkillRoute,
  mapProtoSkillErrorToHttpReply,
  PROTO_SKILL_PATHS,
} from "../../../contexts/skills/src/client/proto-skills.ts";
import {
  deleteSkillRequestSchema,
  discoverCheckoutSkillsRequestSchema,
  executeRevocationRequestSchema,
  exportSkillRequestSchema,
  forkOfficialSkillRequestSchema,
  getSkillCatalogRequestSchema,
  getSkillRequestSchema,
  importSkillRequestSchema,
  listSkillsRequestSchema,
  listSkillVersionsRequestSchema,
  previewRevocationRequestSchema,
  saveSkillRequestSchema,
  SKILL_API_PATHS,
  toggleSkillRequestSchema,
} from "../../../contexts/skills/src/contract.ts";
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

function validateRouteInput(path: string, body: Record<string, unknown>): boolean {
  if (path === SKILL_API_PATHS.list) return listSkillsRequestSchema.safeParse(body).success;
  if (path === SKILL_API_PATHS.get) return getSkillRequestSchema.safeParse(body).success;
  if (path === SKILL_API_PATHS.save) return saveSkillRequestSchema.safeParse(body).success;
  if (path === SKILL_API_PATHS.delete) return deleteSkillRequestSchema.safeParse(body).success;
  if (path === SKILL_API_PATHS.toggle) return toggleSkillRequestSchema.safeParse(body).success;
  if (path === SKILL_API_PATHS.forkOfficial) {
    return forkOfficialSkillRequestSchema.safeParse(body).success;
  }
  if (path === SKILL_API_PATHS.importSkill) {
    return importSkillRequestSchema.safeParse(body).success;
  }
  if (path === SKILL_API_PATHS.exportSkill) {
    return exportSkillRequestSchema.safeParse(body).success;
  }
  if (path === SKILL_API_PATHS.previewRevocation) {
    return previewRevocationRequestSchema.safeParse(body).success;
  }
  if (path === SKILL_API_PATHS.executeRevocation) {
    return executeRevocationRequestSchema.safeParse(body).success;
  }
  if (path === SKILL_API_PATHS.listVersions) {
    return listSkillVersionsRequestSchema.safeParse(body).success;
  }
  if (path === SKILL_API_PATHS.discoverCheckout) {
    return discoverCheckoutSkillsRequestSchema.safeParse(body).success;
  }
  if (path === SKILL_API_PATHS.catalog) {
    return getSkillCatalogRequestSchema.safeParse(body).success;
  }
  return false;
}

async function handleLocalOwnerSkillRoute(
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
    const result = await callProtoSkillRoute(client.rpc, path, payload, context.signal);
    return Response.json(result, { status: 200 });
  } catch (error) {
    const reply = mapProtoSkillErrorToHttpReply(error);
    return Response.json(reply.body, { status: reply.status });
  } finally {
    client.close();
  }
}

async function dispatchSkillRouteOnSession(
  session: Session,
  path: string,
  body: unknown,
  signal?: AbortSignal,
): Promise<{ status: number; body: unknown }> {
  const payload = body === undefined ? {} : body;
  if (!isRecord(payload) || !validateRouteInput(path, payload)) {
    return { status: 400, body: { error: INVALID_REQUEST_DOMAIN_CODE } };
  }
  const rpc = createDaemonRpcClient(session, { acceptServerStreams: false });
  try {
    const result = await callProtoSkillRoute(rpc, path, payload, signal);
    return { status: 200, body: result };
  } catch (error) {
    return mapProtoSkillErrorToHttpReply(error);
  } finally {
    rpc.dispose();
  }
}

/**
 * Register all 13 Skills Protobuf routes onto the shared proto test-helper registry
 * (see `docs/agents/proto-test-helpers.md`).
 */
export function registerProtoSkillRoutes(registry: ProtoBackendRegistry): void {
  const routes: readonly string[] = [...PROTO_SKILL_PATHS];

  for (const route of routes) {
    registry.registerLocalOwnerRoute(route, (context, body) =>
      handleLocalOwnerSkillRoute(route, context, body),
    );
  }

  for (const route of routes) {
    registry.registerDeviceRequestHandler(
      route,
      async (target, routePath, body, existingSession) => {
        const envTarget = target as EnvironmentTarget;
        const provided = isSession(existingSession) ? existingSession : undefined;
        if (!provided) {
          const temporary = await openTestChannel(envTarget, await createDevice());
          try {
            const reply = await dispatchSkillRouteOnSession(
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
        const reply = await dispatchSkillRouteOnSession(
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
