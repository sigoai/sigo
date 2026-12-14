import {
  BOT_API_PATHS,
  BOT_CONVERSATION_PROTOCOL_VERSION,
  BOT_CONVERSATION_VERSION_MISMATCH,
  BOT_MODEL_NOT_READY_STATUS,
  answerDecisionCardRequestSchema,
  botStreamRequestSchema,
  correctDelegatedAnswerRequestSchema,
  createBotRequestSchema,
  createBotTaskRequestSchema,
  deleteBotRequestSchema,
  getBotDocumentRequestSchema,
  getBotRequestSchema,
  listBotTasksRequestSchema,
  markBotReadRequestSchema,
  replyDecisionCardRequestSchema,
  saveBotDocumentRequestSchema,
  sendBotMessageRequestSchema,
  stopBotTurnRequestSchema,
  updateBotPolicyRequestSchema,
  updateBotRequestSchema,
  updateBotTaskRequestSchema,
  type BotModelNotReadyResponse,
  type BotStreamEvent,
  type GetBotResponse,
} from "@sigo/bots/contract";
import { BotModelNotReadyError, BotServiceError, type BotService } from "@sigo/bots/server";
import { ModelAccessError, type ModelAccessService } from "@sigo/model-access/server";
import { topicRequestSchema } from "@sigo/relay/contract";

import type { BotRuntimeApiOptions } from "./api-context.ts";
import type { BotScopeRoute } from "./bot-route-auth.ts";
import { createBotScopeRoute } from "./bot-route-auth.ts";
import { streamBotTopic } from "./bot-topic.ts";
import { maybeOpenOnboardingConnectorsCard } from "./connectors-api.ts";
import {
  onApiClose,
  type ApiRequest,
  type ApiResponse,
  reject,
  send,
  writeResponse,
} from "./http-io.ts";

const STREAM_HEADERS = {
  "Content-Type": "application/x-ndjson",
  "Cache-Control": "no-store, no-transform",
  "X-Accel-Buffering": "no",
} as const;

const HEARTBEAT_MS = 15_000;
const SESSION_CHECK_MS = 1_000;
const HIGH_WATER_BYTES = 16 * 1024;
const encoder = new TextEncoder();

function encodeEvent(event: BotStreamEvent & { readonly protocolVersion?: number }): Uint8Array {
  return encoder.encode(`${JSON.stringify(event)}\n`);
}

/** The typed `ModelAccessError` that keeps a Bot model from answering, for a 412 refusal body. */
function refusalError(modelAccess: ModelAccessService, botId: string) {
  const resolution = modelAccess.resolveBotModel({ botId, slot: "brain" });
  return resolution.ok ? undefined : resolution.error.error;
}

function handleBotError(
  response: ApiResponse,
  options: BotRuntimeApiOptions,
  error: unknown,
): void {
  if (error instanceof BotModelNotReadyError) {
    const normalizedError = refusalError(options.modelAccess, error.botId);
    return send(response, BOT_MODEL_NOT_READY_STATUS, {
      error: "model_not_ready",
      message: error.message,
      modelReadiness: error.modelReadiness,
      ...(normalizedError !== undefined && { normalizedError }),
    } satisfies BotModelNotReadyResponse);
  }
  if (error instanceof BotServiceError) {
    if (error.code === "bot_not_found" || error.code === "task_not_found") {
      return reject(response, 404, error.code);
    }
    if (error.code === "bot_recovery_unavailable") return reject(response, 503, error.code);
    if (error.code === "bot_paused" || error.code === "bot_stop_pending") {
      return reject(response, 409, error.code);
    }
    return reject(response, 400, error.code);
  }
  if (error instanceof ModelAccessError) {
    const status =
      error.error.kind === "auth_failed"
        ? 401
        : error.error.kind === "quota_exhausted" || error.error.kind === "rate_limited"
          ? 429
          : error.error.kind === "circuit_open" ||
              error.error.kind === "cli_unavailable" ||
              error.error.kind === "transient"
            ? 503
            : 400;
    return send(response, status, {
      error: error.error.code,
      message: error.error.message,
      normalizedError: error.error,
    });
  }
  throw error;
}

function streamBotEvents(
  request: ApiRequest,
  bots: BotService,
  botId: string | undefined,
  conversation: GetBotResponse | undefined,
  access: {
    active(): boolean;
    watch(controller: AbortController): () => void;
  },
): Response {
  const controller = new AbortController();
  const { signal } = controller;
  const onClose = () => controller.abort();
  const unwatchRequest = onApiClose(request, onClose);
  const unwatch = access.watch(controller);

  let open = true;
  let unsubscribe: (() => void) | undefined;
  let heartbeatTimer: ReturnType<typeof setInterval> | undefined;
  let sessionTimer: ReturnType<typeof setInterval> | undefined;

  function release(): void {
    unsubscribe?.();
    unsubscribe = undefined;
    if (heartbeatTimer) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = undefined;
    }
    if (sessionTimer) {
      clearInterval(sessionTimer);
      sessionTimer = undefined;
    }
    unwatch();
    unwatchRequest();
  }

  const stream = new ReadableStream<Uint8Array>(
    {
      start(sink) {
        function finish(): void {
          if (!open) return;
          open = false;
          release();
          try {
            sink.close();
          } catch {
            // Stream already closed or cancelled.
          }
        }

        function enqueue(event: BotStreamEvent & { readonly protocolVersion?: number }): void {
          if (!open || signal.aborted) return;
          if (!access.active()) {
            controller.abort();
            return;
          }
          sink.enqueue(encodeEvent(event));
        }

        enqueue({
          kind: "snapshot",
          protocolVersion: BOT_CONVERSATION_PROTOCOL_VERSION,
          revision: bots.getRevision(),
          environmentId: bots.environmentId,
          bots: bots.listBots(),
          ...(conversation !== undefined && { conversation }),
        });

        unsubscribe = bots.subscribe((event) => {
          if (botId !== undefined) {
            if (
              (event.kind === "conversation_item" ||
                event.kind === "part_started" ||
                event.kind === "part_delta" ||
                event.kind === "part_reset" ||
                event.kind === "part_completed" ||
                event.kind === "turn_finished" ||
                event.kind === "documents_updated" ||
                event.kind === "task_updated" ||
                event.kind === "decision_card_updated" ||
                event.kind === "delegated_answer_updated" ||
                event.kind === "proof_updated" ||
                event.kind === "model_readiness_updated") &&
              event.botId !== botId
            ) {
              return;
            }
          }
          enqueue(event);
        });

        heartbeatTimer = setInterval(() => {
          if (!open || signal.aborted) return;
          if (!access.active()) {
            controller.abort();
            return;
          }
          enqueue({
            kind: "heartbeat",
            revision: bots.getRevision(),
            at: Date.now(),
          });
        }, HEARTBEAT_MS);

        sessionTimer = setInterval(() => {
          if (!access.active()) controller.abort();
        }, SESSION_CHECK_MS);

        if (signal.aborted) finish();
        else signal.addEventListener("abort", finish, { once: true });
      },
      cancel() {
        if (!open) return;
        open = false;
        release();
        controller.abort();
      },
    },
    new ByteLengthQueuingStrategy({ highWaterMark: HIGH_WATER_BYTES }),
  );

  return new Response(stream, { status: 200, headers: STREAM_HEADERS });
}

async function handleList(response: ApiResponse, options: BotRuntimeApiOptions): Promise<void> {
  return send(response, 200, {
    environmentId: options.environmentId,
    revision: options.bots.getRevision(),
    bots: options.bots.listBots(),
  });
}

async function handleCreate(
  response: ApiResponse,
  options: BotRuntimeApiOptions,
  body: unknown,
): Promise<void> {
  const parsed = createBotRequestSchema.safeParse(body);
  if (!parsed.success) return reject(response, 400, "invalid_request");
  try {
    const created = await options.bots.createBot(parsed.data);
    maybeOpenOnboardingConnectorsCard(options.bots, created.bot);
    return send(response, 200, created);
  } catch (error) {
    return handleBotError(response, options, error);
  }
}

async function handleGet(
  response: ApiResponse,
  options: BotRuntimeApiOptions,
  body: unknown,
): Promise<void> {
  const parsed = getBotRequestSchema.safeParse(body);
  if (!parsed.success) return reject(response, 400, "invalid_request");
  if (parsed.data.protocolVersion !== BOT_CONVERSATION_PROTOCOL_VERSION) {
    return reject(response, 409, BOT_CONVERSATION_VERSION_MISMATCH);
  }
  const result = options.bots.getBot(parsed.data.botId);
  if (!result) return reject(response, 404, "bot_not_found");
  return send(response, 200, { ...result, protocolVersion: BOT_CONVERSATION_PROTOCOL_VERSION });
}

async function handleMessage(
  response: ApiResponse,
  options: BotRuntimeApiOptions,
  body: unknown,
): Promise<void> {
  const parsed = sendBotMessageRequestSchema.safeParse(body);
  if (!parsed.success) return reject(response, 400, "invalid_request");
  try {
    const result = await options.bots.sendMessage(parsed.data);
    return send(response, 200, result);
  } catch (error) {
    return handleBotError(response, options, error);
  }
}

async function handleMarkRead(
  response: ApiResponse,
  options: BotRuntimeApiOptions,
  body: unknown,
): Promise<void> {
  const parsed = markBotReadRequestSchema.safeParse(body);
  if (!parsed.success) return reject(response, 400, "invalid_request");
  const bot = options.bots.markRead(parsed.data.botId, parsed.data.readSeq);
  if (!bot) return reject(response, 404, "bot_not_found");
  return send(response, 200, { bot });
}

async function handleUpdate(
  response: ApiResponse,
  options: BotRuntimeApiOptions,
  body: unknown,
): Promise<void> {
  const parsed = updateBotRequestSchema.safeParse(body);
  if (!parsed.success) return reject(response, 400, "invalid_request");
  try {
    const bot = options.bots.updateBot(parsed.data);
    if (!bot) return reject(response, 404, "bot_not_found");
    return send(response, 200, { bot });
  } catch (error) {
    return handleBotError(response, options, error);
  }
}

async function handleGetDocument(
  response: ApiResponse,
  options: BotRuntimeApiOptions,
  body: unknown,
): Promise<void> {
  const parsed = getBotDocumentRequestSchema.safeParse(body);
  if (!parsed.success) return reject(response, 400, "invalid_request");
  const doc = options.bots.getDocument(parsed.data.botId, parsed.data.kind);
  if (!doc) return reject(response, 404, "bot_not_found");
  return send(response, 200, { document: doc });
}

async function handleSaveDocument(
  response: ApiResponse,
  options: BotRuntimeApiOptions,
  body: unknown,
): Promise<void> {
  const parsed = saveBotDocumentRequestSchema.safeParse(body);
  if (!parsed.success) return reject(response, 400, "invalid_request");
  const result = await options.bots.saveDocument(
    parsed.data.botId,
    parsed.data.kind,
    parsed.data.content,
  );
  if (!result) return reject(response, 404, "bot_not_found");
  return send(response, 200, result);
}

async function handleDelete(
  response: ApiResponse,
  options: BotRuntimeApiOptions,
  body: unknown,
): Promise<void> {
  const parsed = deleteBotRequestSchema.safeParse(body);
  if (!parsed.success) return reject(response, 400, "invalid_request");
  const deleted = await options.bots.deleteBot(parsed.data.botId);
  if (!deleted) return reject(response, 404, "bot_not_found");
  return send(response, 200, { deleted: true, botId: parsed.data.botId });
}

async function handleListTasks(
  response: ApiResponse,
  options: BotRuntimeApiOptions,
  body: unknown,
): Promise<void> {
  const parsed = listBotTasksRequestSchema.safeParse(body);
  if (!parsed.success) return reject(response, 400, "invalid_request");
  if (!options.bots.getBot(parsed.data.botId)) return reject(response, 404, "bot_not_found");
  return send(response, 200, {
    tasks: options.bots.listTasks(parsed.data.botId),
    decisionCards: options.bots.listDecisionCards(parsed.data.botId),
    delegatedAnswers: options.bots.listDelegatedAnswers(parsed.data.botId),
  });
}

async function handleCreateTask(
  response: ApiResponse,
  options: BotRuntimeApiOptions,
  body: unknown,
): Promise<void> {
  const parsed = createBotTaskRequestSchema.safeParse(body);
  if (!parsed.success) return reject(response, 400, "invalid_request");
  if (!options.bots.getBot(parsed.data.botId)) return reject(response, 404, "bot_not_found");
  const created = await options.bots.createTask(parsed.data);
  return send(response, 200, created);
}

async function handleUpdateTask(
  response: ApiResponse,
  options: BotRuntimeApiOptions,
  body: unknown,
): Promise<void> {
  const parsed = updateBotTaskRequestSchema.safeParse(body);
  if (!parsed.success) return reject(response, 400, "invalid_request");
  const updated = await options.bots.updateTask(parsed.data);
  if (!updated) return reject(response, 404, "task_not_found");
  return send(response, 200, updated);
}

async function handleAnswerDecision(
  response: ApiResponse,
  options: BotRuntimeApiOptions,
  body: unknown,
  actorLabel: string,
): Promise<void> {
  const parsed = answerDecisionCardRequestSchema.safeParse(body);
  if (!parsed.success) return reject(response, 400, "invalid_request");
  try {
    const settled = await options.bots.answerDecisionCard(parsed.data, actorLabel);
    if (!settled.ok && settled.reason === "not_found") {
      return reject(response, 404, "decision_not_found");
    }
    return send(response, 200, settled);
  } catch (error) {
    return handleBotError(response, options, error);
  }
}

async function handleReplyDecision(
  response: ApiResponse,
  options: BotRuntimeApiOptions,
  body: unknown,
): Promise<void> {
  const parsed = replyDecisionCardRequestSchema.safeParse(body);
  if (!parsed.success) return reject(response, 400, "invalid_request");
  try {
    const result = await options.bots.replyToDecisionCard(parsed.data);
    return send(response, 200, result);
  } catch (error) {
    return handleBotError(response, options, error);
  }
}

async function handleCorrectDelegated(
  response: ApiResponse,
  options: BotRuntimeApiOptions,
  body: unknown,
): Promise<void> {
  const parsed = correctDelegatedAnswerRequestSchema.safeParse(body);
  if (!parsed.success) return reject(response, 400, "invalid_request");
  const result = await options.bots.correctDelegatedAnswer(parsed.data);
  if (!result) return reject(response, 404, "delegated_answer_not_found");
  return send(response, 200, result);
}

async function handleUpdatePolicy(
  response: ApiResponse,
  options: BotRuntimeApiOptions,
  body: unknown,
): Promise<void> {
  const parsed = updateBotPolicyRequestSchema.safeParse(body);
  if (!parsed.success) return reject(response, 400, "invalid_request");
  const bot = options.bots.updatePolicy(parsed.data);
  if (!bot) return reject(response, 404, "bot_not_found");
  return send(response, 200, { bot });
}

async function handleBotInbox(response: ApiResponse, options: BotRuntimeApiOptions): Promise<void> {
  return send(response, 200, {
    environmentId: options.environmentId,
    revision: options.bots.getRevision(),
    entries: options.bots.listInboxEntries(),
  });
}

/** Routes for Bot management, single continuous conversation, tasks, decisions, delegated answers, and NDJSON streaming. */
export const BOT_ROUTES: Readonly<Record<string, BotScopeRoute>> = {
  [BOT_API_PATHS.list]: createBotScopeRoute((_req, res, options) => handleList(res, options)),
  [BOT_API_PATHS.create]: createBotScopeRoute((_req, res, options, body) =>
    handleCreate(res, options, body),
  ),
  [BOT_API_PATHS.get]: createBotScopeRoute((_req, res, options, body) =>
    handleGet(res, options, body),
  ),
  [BOT_API_PATHS.message]: createBotScopeRoute((_req, res, options, body) =>
    handleMessage(res, options, body),
  ),
  [BOT_API_PATHS.stop]: createBotScopeRoute(async (_req, res, options, body) => {
    const parsed = stopBotTurnRequestSchema.safeParse(body);
    if (!parsed.success) return reject(res, 400, "invalid_request");
    return send(res, 200, await options.bots.stopTurn(parsed.data));
  }),
  [BOT_API_PATHS.stream]: createBotScopeRoute(async (req, res, options, body, access) => {
    const parsed = botStreamRequestSchema.safeParse(body ?? {});
    if (!parsed.success) return reject(res, 400, "invalid_request");
    const { botId, protocolVersion } = parsed.data;
    if (protocolVersion !== BOT_CONVERSATION_PROTOCOL_VERSION) {
      return reject(res, 409, BOT_CONVERSATION_VERSION_MISMATCH);
    }
    const conversation = botId ? options.bots.getBot(botId) : undefined;
    if (botId && !conversation) return reject(res, 404, "bot_not_found");
    if (typeof body === "object" && body !== null && "subscription" in body) {
      const topic = topicRequestSchema.safeParse(body);
      if (!topic.success) return reject(res, 400, "invalid_request");
      return writeResponse(
        res,
        streamBotTopic(req, options.bots, botId, access, topic.data.cursor),
      );
    }
    return writeResponse(res, streamBotEvents(req, options.bots, botId, conversation, access));
  }),
  [BOT_API_PATHS.markRead]: createBotScopeRoute((_req, res, options, body) =>
    handleMarkRead(res, options, body),
  ),
  [BOT_API_PATHS.update]: createBotScopeRoute((_req, res, options, body) =>
    handleUpdate(res, options, body),
  ),
  [BOT_API_PATHS.getDocument]: createBotScopeRoute((_req, res, options, body) =>
    handleGetDocument(res, options, body),
  ),
  [BOT_API_PATHS.saveDocument]: createBotScopeRoute((_req, res, options, body) =>
    handleSaveDocument(res, options, body),
  ),
  [BOT_API_PATHS.delete]: createBotScopeRoute((_req, res, options, body) =>
    handleDelete(res, options, body),
  ),
  [BOT_API_PATHS.listTasks]: createBotScopeRoute((_req, res, options, body) =>
    handleListTasks(res, options, body),
  ),
  [BOT_API_PATHS.createTask]: createBotScopeRoute((_req, res, options, body) =>
    handleCreateTask(res, options, body),
  ),
  [BOT_API_PATHS.updateTask]: createBotScopeRoute((_req, res, options, body) =>
    handleUpdateTask(res, options, body),
  ),
  [BOT_API_PATHS.answerDecision]: createBotScopeRoute((_req, res, options, body, access) =>
    handleAnswerDecision(res, options, body, access.actorLabel),
  ),
  [BOT_API_PATHS.replyDecision]: createBotScopeRoute((_req, res, options, body) =>
    handleReplyDecision(res, options, body),
  ),
  [BOT_API_PATHS.correctDelegated]: createBotScopeRoute((_req, res, options, body) =>
    handleCorrectDelegated(res, options, body),
  ),
  [BOT_API_PATHS.updatePolicy]: createBotScopeRoute((_req, res, options, body) =>
    handleUpdatePolicy(res, options, body),
  ),
  [BOT_API_PATHS.inbox]: createBotScopeRoute((_req, res, options) => handleBotInbox(res, options)),
};
