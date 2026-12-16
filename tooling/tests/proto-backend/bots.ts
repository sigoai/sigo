import {
  callProtoBotRoute,
  mapProtoBotErrorToHttpReply,
  openProtoBotStreamResponse,
  PROTO_BOT_PATHS,
} from "../../../contexts/bots/src/client/proto-bots.ts";
import {
  answerDecisionCardRequestSchema,
  BOT_API_PATHS,
  botStreamRequestSchema,
  correctDelegatedAnswerRequestSchema,
  createBotRequestSchema,
  createBotTaskRequestSchema,
  deleteBotRequestSchema,
  getBotDocumentRequestSchema,
  getBotRequestSchema,
  getProofDiffRequestSchema,
  listBotTasksRequestSchema,
  listDeliveryProofsRequestSchema,
  markBotReadRequestSchema,
  openLivePreviewRequestSchema,
  replyDecisionCardRequestSchema,
  saveBotDocumentRequestSchema,
  sendBotMessageRequestSchema,
  stopBotTurnRequestSchema,
  submitDeliveryProofRequestSchema,
  updateBotPolicyRequestSchema,
  updateBotRequestSchema,
  updateBotTaskRequestSchema,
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
  if (path === BOT_API_PATHS.message) return sendBotMessageRequestSchema.safeParse(body).success;
  if (path === BOT_API_PATHS.stop) return stopBotTurnRequestSchema.safeParse(body).success;
  if (path === BOT_API_PATHS.markRead) return markBotReadRequestSchema.safeParse(body).success;
  if (path === BOT_API_PATHS.answerDecision) {
    return answerDecisionCardRequestSchema.safeParse(body).success;
  }
  if (path === BOT_API_PATHS.replyDecision) {
    return replyDecisionCardRequestSchema.safeParse(body).success;
  }
  if (path === BOT_API_PATHS.listTasks) {
    return listBotTasksRequestSchema.safeParse(body).success;
  }
  if (path === BOT_API_PATHS.createTask) {
    return createBotTaskRequestSchema.safeParse(body).success;
  }
  if (path === BOT_API_PATHS.updateTask) {
    return updateBotTaskRequestSchema.safeParse(body).success;
  }
  if (path === BOT_API_PATHS.correctDelegated) {
    return correctDelegatedAnswerRequestSchema.safeParse(body).success;
  }
  if (path === BOT_API_PATHS.updatePolicy) {
    return updateBotPolicyRequestSchema.safeParse(body).success;
  }
  if (path === BOT_API_PATHS.inbox) return true;
  if (path === BOT_API_PATHS.submitDelivery) {
    return submitDeliveryProofRequestSchema.safeParse(body).success;
  }
  if (path === BOT_API_PATHS.listProofs) {
    return listDeliveryProofsRequestSchema.safeParse(body).success;
  }
  if (path === BOT_API_PATHS.getProofDiff) {
    return getProofDiffRequestSchema.safeParse(body).success;
  }
  if (path === BOT_API_PATHS.openPreview || path === BOT_API_PATHS.wakePreview) {
    return openLivePreviewRequestSchema.safeParse(body).success;
  }
  if (path === BOT_API_PATHS.stream) return botStreamRequestSchema.safeParse(body).success;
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
  if (path === BOT_API_PATHS.stream) {
    return openProtoBotStreamResponse(client.rpc, payload, context.signal, () => client.close());
  }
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

async function dispatchBotRouteOnSession(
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
    const result = await callProtoBotRoute(rpc, path, payload, signal);
    return { status: 200, body: result };
  } catch (error) {
    return mapProtoBotErrorToHttpReply(error);
  } finally {
    rpc.dispose();
  }
}

const BOT_UNARY_ROUTES: readonly string[] = [...PROTO_BOT_PATHS];

/**
 * Register Bots CRUD, Materials, durable turn, decision card, and streaming Protobuf routes onto
 * the shared proto test-helper registry (see `docs/agents/proto-test-helpers.md`).
 */
export function registerProtoBotRoutes(registry: ProtoBackendRegistry): void {
  for (const route of [...BOT_UNARY_ROUTES, BOT_API_PATHS.stream]) {
    registry.registerLocalOwnerRoute(route, (context, body) =>
      handleLocalOwnerBotRoute(route, context, body),
    );
  }

  for (const route of BOT_UNARY_ROUTES) {
    registry.registerDeviceRequestHandler(
      route,
      async (target, routePath, body, existingSession) => {
        const envTarget = target as EnvironmentTarget;
        const provided = isSession(existingSession) ? existingSession : undefined;
        if (!provided) {
          const temporary = await openTestChannel(envTarget, await createDevice());
          try {
            const reply = await dispatchBotRouteOnSession(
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
        const reply = await dispatchBotRouteOnSession(
          provided,
          routePath,
          body,
          AbortSignal.timeout(15_000),
        );
        return { status: reply.status, body: reply.body, session: provided };
      },
    );
  }

  registry.registerDeviceStreamHandler(
    BOT_API_PATHS.stream,
    async (target, _path, body, existingSession) => {
      const payload = body === undefined ? {} : body;
      const envTarget = target as EnvironmentTarget;
      const provided = isSession(existingSession) ? existingSession : undefined;
      const temporary = provided
        ? undefined
        : await openTestChannel(envTarget, await createDevice());
      const session = provided ?? temporary!.session;
      const rpc = createDaemonRpcClient(session, { acceptServerStreams: false });
      const controller = new AbortController();
      let closed = false;
      const cleanup = () => {
        if (closed) return;
        closed = true;
        rpc.dispose();
        temporary?.session.close();
      };
      const response = await openProtoBotStreamResponse(
        rpc,
        isRecord(payload) ? payload : {},
        AbortSignal.any([controller.signal, AbortSignal.timeout(120_000)]),
        cleanup,
      );
      async function* lines() {
        let pending = "";
        const decode = new TextDecoder();
        const reader = response.body?.getReader();
        try {
          if (!reader) return;
          while (true) {
            const chunk = await reader.read();
            if (chunk.done) break;
            pending += decode.decode(chunk.value, { stream: true });
            for (let end = pending.indexOf("\n"); end !== -1; end = pending.indexOf("\n")) {
              yield JSON.parse(pending.slice(0, end)) as unknown;
              pending = pending.slice(end + 1);
            }
          }
        } finally {
          await reader?.cancel();
          cleanup();
        }
      }
      return {
        status: response.status,
        lines: lines(),
        close: () => {
          controller.abort();
          cleanup();
        },
      };
    },
  );
}
