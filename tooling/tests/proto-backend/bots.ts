import { BotConversationError } from "../../../contexts/bots/src/client/bot-conversation-protocol.ts";
import {
  callProtoBotRoute,
  ProtoBotRpcError,
} from "../../../contexts/bots/src/client/proto-bots.ts";
import {
  BOT_API_PATHS,
  BOT_CONVERSATION_VERSION_MISMATCH,
  createBotRequestSchema,
  deleteBotRequestSchema,
  getBotDocumentRequestSchema,
  getBotRequestSchema,
  saveBotDocumentRequestSchema,
  updateBotRequestSchema,
} from "../../../contexts/bots/src/contract.ts";
import {
  BOT_CONVERSATION_VERSION_MISMATCH_DOMAIN_CODE,
  BOT_NOT_FOUND_DOMAIN_CODE,
  INVALID_REQUEST_DOMAIN_CODE,
  isDaemonRpcError,
  RUNTIME_UNAVAILABLE_DOMAIN_CODE,
  StatusCode,
} from "../../../packages/daemon-protocol/src/index.ts";
import { connectProtoLocalDaemon } from "./local-client.ts";
import type { ProtoBackendRegistry, ProtoLocalOwnerContext } from "./registry.ts";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function mapBotErrorToHttpResponse(error: unknown): Response {
  if (error instanceof BotConversationError) {
    if (error.kind === "not_found") {
      return Response.json({ error: BOT_NOT_FOUND_DOMAIN_CODE }, { status: 404 });
    }
    if (error.kind === "unsupported_version") {
      return Response.json({ error: BOT_CONVERSATION_VERSION_MISMATCH }, { status: 409 });
    }
    return Response.json({ error: "invalid_response" }, { status: 502 });
  }

  const rpcErr =
    error instanceof ProtoBotRpcError
      ? { status: error.status, domainCode: error.domainCode }
      : isDaemonRpcError(error)
        ? { status: error.status, domainCode: error.domainCode }
        : undefined;

  if (rpcErr) {
    if (
      rpcErr.domainCode === INVALID_REQUEST_DOMAIN_CODE ||
      rpcErr.status === StatusCode.INVALID_ARGUMENT
    ) {
      return Response.json({ error: INVALID_REQUEST_DOMAIN_CODE }, { status: 400 });
    }
    if (rpcErr.domainCode === BOT_NOT_FOUND_DOMAIN_CODE || rpcErr.status === StatusCode.NOT_FOUND) {
      return Response.json({ error: BOT_NOT_FOUND_DOMAIN_CODE }, { status: 404 });
    }
    if (
      rpcErr.domainCode === BOT_CONVERSATION_VERSION_MISMATCH_DOMAIN_CODE ||
      rpcErr.status === StatusCode.FAILED_PRECONDITION
    ) {
      return Response.json(
        { error: BOT_CONVERSATION_VERSION_MISMATCH_DOMAIN_CODE },
        { status: 409 },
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
  if (path === BOT_API_PATHS.list) return true;
  if (path === BOT_API_PATHS.create) return createBotRequestSchema.safeParse(body).success;
  if (path === BOT_API_PATHS.get) return getBotRequestSchema.safeParse(body).success;
  if (path === BOT_API_PATHS.update) return updateBotRequestSchema.safeParse(body).success;
  if (path === BOT_API_PATHS.delete) return deleteBotRequestSchema.safeParse(body).success;
  if (path === BOT_API_PATHS.getDocument) {
    return getBotDocumentRequestSchema.safeParse(body).success;
  }
  if (path === BOT_API_PATHS.saveDocument) {
    return saveBotDocumentRequestSchema.safeParse(body).success;
  }
  return false;
}

async function handleLocalOwnerBotRoute(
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
    const result = await callProtoBotRoute(client.rpc, path, payload, context.signal);
    return Response.json(result, { status: 200 });
  } catch (error) {
    return mapBotErrorToHttpResponse(error);
  } finally {
    client.close();
  }
}

const BOT_LOCAL_OWNER_ROUTES: readonly string[] = [
  BOT_API_PATHS.list,
  BOT_API_PATHS.create,
  BOT_API_PATHS.get,
  BOT_API_PATHS.update,
  BOT_API_PATHS.delete,
  BOT_API_PATHS.getDocument,
  BOT_API_PATHS.saveDocument,
];

/**
 * Register SIGO-836 Bots CRUD & Materials Protobuf routes onto the shared proto test-helper
 * registry (see `docs/agents/proto-test-helpers.md`).
 */
export function registerProtoBotRoutes(registry: ProtoBackendRegistry): void {
  for (const route of BOT_LOCAL_OWNER_ROUTES) {
    registry.registerLocalOwnerRoute(route, (context, body) =>
      handleLocalOwnerBotRoute(route, context, body),
    );
  }
}
