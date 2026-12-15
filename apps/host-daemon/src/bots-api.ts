import {
  BOT_API_PATHS,
  BOT_CONVERSATION_PROTOCOL_VERSION,
  BOT_CONVERSATION_VERSION_MISMATCH,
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
} from "@sigo/bots/contract";
import { topicRequestSchema } from "@sigo/relay/contract";

import type { BotRuntimeApiOptions } from "./api-context.ts";
import { createBotScopeRoute, type BotScopeRoute } from "./bot-route-auth.ts";
import { streamBotTopic } from "./bot-topic.ts";
import { handleBotError } from "./bots-api-errors.ts";
import { streamBotEvents } from "./bots-api-stream.ts";
import { maybeOpenOnboardingConnectorsCard } from "./connectors-api.ts";
import { type ApiResponse, reject, send, writeResponse } from "./http-io.ts";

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
  actorLabel: string,
): Promise<void> {
  const parsed = replyDecisionCardRequestSchema.safeParse(body);
  if (!parsed.success) return reject(response, 400, "invalid_request");
  try {
    const result = await options.bots.replyToDecisionCard(parsed.data, actorLabel);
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
  [BOT_API_PATHS.replyDecision]: createBotScopeRoute((_req, res, options, body, access) =>
    handleReplyDecision(res, options, body, access.actorLabel),
  ),
  [BOT_API_PATHS.correctDelegated]: createBotScopeRoute((_req, res, options, body) =>
    handleCorrectDelegated(res, options, body),
  ),
  [BOT_API_PATHS.updatePolicy]: createBotScopeRoute((_req, res, options, body) =>
    handleUpdatePolicy(res, options, body),
  ),
  [BOT_API_PATHS.inbox]: createBotScopeRoute((_req, res, options) => handleBotInbox(res, options)),
};
