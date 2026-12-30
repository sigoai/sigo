import { z } from "zod";

import {
  answerDecisionCard,
  archiveBotConversation,
  createBot,
  deleteBot,
  deleteBotConversation,
  getBotConversation,
  getBotDocument,
  listBotConversations,
  listBotInbox,
  listBots,
  markBotRead,
  openLivePreview,
  renameBotConversation,
  replyDecisionCard,
  saveBotDocument,
  sendBotMessage,
  startCleanBotContext,
  stopBotTurn,
  streamBots,
  updateBot,
  updateBotPolicy,
  wakeLivePreview,
} from "../../../contexts/bots/src/client.ts";
import {
  answerDecisionCardRequestSchema,
  BOT_CONVERSATION_PROTOCOL_VERSION,
  botConversationTargetSchema,
  createBotRequestSchema,
  deleteBotRequestSchema,
  getBotDocumentRequestSchema,
  getBotRequestSchema,
  markBotReadRequestSchema,
  openLivePreviewRequestSchema,
  renameBotConversationRequestSchema,
  replyDecisionCardRequestSchema,
  saveBotDocumentRequestSchema,
  sendBotMessageRequestSchema,
  stopBotTurnRequestSchema,
  updateBotPolicyRequestSchema,
  updateBotRequestSchema,
  type BotStreamEvent,
} from "../../../contexts/bots/src/contract.ts";
import {
  BotsService,
  createDaemonRpcClient,
  DOMAIN_CODES,
  type DaemonRpcClient,
} from "../../../packages/daemon-protocol/src/index.ts";
import { createDevice, openTestChannel, type EnvironmentTarget } from "../environment-client.ts";
import { botErrorResponse } from "./bot-errors.ts";
import { readBotWithMain } from "./bot-read.ts";
import type { ProtoBackendRegistry } from "./registry.ts";
import { BOT_API_PATHS } from "./test-paths.ts";
import { isTestSession, registerTypedDeviceRoutes } from "./typed-device-routes.ts";
import { registerTypedRoutes, typedRoute } from "./typed-routes.ts";

const anyBody = z.unknown();

const BOT_ROUTES = {
  [BOT_API_PATHS.conversation]: typedRoute(
    z.object({ botId: z.string(), conversationId: z.string() }),
    (rpc, { botId, conversationId }, signal) =>
      getBotConversation(rpc, botId, conversationId, signal),
  ),
  [BOT_API_PATHS.conversations]: typedRoute(
    z.object({ botId: z.string() }),
    async (rpc, { botId }, signal) => ({
      conversations: await listBotConversations(rpc, botId, signal),
    }),
  ),
  [BOT_API_PATHS.renameConversation]: typedRoute(
    renameBotConversationRequestSchema,
    async (rpc, request, signal) => ({
      conversation: await renameBotConversation(rpc, request, signal),
    }),
  ),
  [BOT_API_PATHS.archiveConversation]: typedRoute(
    botConversationTargetSchema,
    archiveBotConversation,
  ),
  [BOT_API_PATHS.deleteConversation]: typedRoute(
    botConversationTargetSchema,
    deleteBotConversation,
  ),
  [BOT_API_PATHS.list]: typedRoute(anyBody, (rpc, _body, signal) => listBots(rpc, signal)),
  [BOT_API_PATHS.create]: typedRoute(createBotRequestSchema, createBot),
  // The product always asks for its own version, so a spec that probes another one calls the RPC.
  [BOT_API_PATHS.get]: typedRoute(
    getBotRequestSchema,
    async (rpc, { botId, protocolVersion = BOT_CONVERSATION_PROTOCOL_VERSION }, signal) => {
      if (protocolVersion !== BOT_CONVERSATION_PROTOCOL_VERSION)
        return rpc.unary(
          BotsService.method.getBot,
          { botId, protocolVersion },
          signal && { signal },
        );
      return { ...(await readBotWithMain(rpc, botId, signal)), protocolVersion };
    },
  ),
  [BOT_API_PATHS.update]: typedRoute(updateBotRequestSchema, updateBot),
  [BOT_API_PATHS.delete]: typedRoute(deleteBotRequestSchema, (rpc, { botId }, signal) =>
    deleteBot(rpc, botId, signal),
  ),
  [BOT_API_PATHS.getDocument]: typedRoute(
    getBotDocumentRequestSchema,
    (rpc, { botId, kind }, signal) => getBotDocument(rpc, botId, kind, signal),
  ),
  [BOT_API_PATHS.saveDocument]: typedRoute(
    saveBotDocumentRequestSchema,
    (rpc, { botId, kind, content }, signal) => saveBotDocument(rpc, botId, kind, content, signal),
  ),
  [BOT_API_PATHS.message]: typedRoute(sendBotMessageRequestSchema, sendBotMessage),
  [BOT_API_PATHS.stop]: typedRoute(stopBotTurnRequestSchema, stopBotTurn),
  [BOT_API_PATHS.markRead]: typedRoute(
    markBotReadRequestSchema,
    (rpc, { botId, conversationId, readSeq }, signal) =>
      markBotRead(rpc, botId, conversationId, readSeq, signal),
  ),
  [BOT_API_PATHS.startFresh]: typedRoute(
    z.object({ botId: z.string(), conversationId: z.string() }),
    async (rpc, { botId, conversationId }, signal) => {
      await startCleanBotContext(rpc, botId, conversationId, signal);
      return {};
    },
  ),
  [BOT_API_PATHS.answerDecision]: typedRoute(answerDecisionCardRequestSchema, answerDecisionCard),
  [BOT_API_PATHS.replyDecision]: typedRoute(replyDecisionCardRequestSchema, replyDecisionCard),
  [BOT_API_PATHS.updatePolicy]: typedRoute(updateBotPolicyRequestSchema, updateBotPolicy),
  [BOT_API_PATHS.inbox]: typedRoute(anyBody, (rpc, _body, signal) => listBotInbox(rpc, signal)),
  [BOT_API_PATHS.openPreview]: typedRoute(openLivePreviewRequestSchema, openLivePreview),
  [BOT_API_PATHS.wakePreview]: typedRoute(
    openLivePreviewRequestSchema,
    (rpc, { botId, attemptId }, signal) => wakeLivePreview(rpc, botId, attemptId, signal),
  ),
};

const streamRequestSchema = z.object({ botId: z.string().min(1).optional() });

/** Open the product's Bot stream; a refusal before its first event becomes the response status. */
async function openBotEvents(rpc: DaemonRpcClient, botId: string | undefined, signal: AbortSignal) {
  const events: BotStreamEvent[] = [];
  let wake = () => {};
  let ended = false;
  let failure: unknown;
  const finished = streamBots(rpc, {
    botId,
    signal,
    onEvent(event) {
      events.push(event);
      wake();
    },
  })
    .catch((error: unknown) => {
      failure = error;
    })
    .finally(() => {
      ended = true;
      wake();
    });
  const waitForChange = async () => {
    if (events.length > 0 || ended) return;
    await new Promise<void>((resolve) => {
      wake = resolve;
    });
  };
  await waitForChange();
  if (events.length === 0) {
    await finished;
    const { status } = botErrorResponse(failure);
    return { status, lines: (async function* () {})() };
  }
  async function* lines(): AsyncGenerator {
    while (true) {
      await waitForChange();
      const event = events.shift();
      if (!event) return;
      yield event;
    }
  }
  return { status: 200, lines: lines() };
}

/**
 * Register the Bots calls for the Local owner and Trusted devices, plus the device event stream
 * (see `docs/agents/proto-test-helpers.md`).
 */
export function registerProtoBotRoutes(registry: ProtoBackendRegistry): void {
  registerTypedRoutes(registry, BOT_ROUTES, botErrorResponse);
  registerTypedDeviceRoutes(registry, BOT_ROUTES, botErrorResponse);

  registry.registerDeviceStreamHandler(
    BOT_API_PATHS.stream,
    async (target, _path, body, existing) => {
      const request = streamRequestSchema.safeParse(body ?? {});
      if (!request.success) throw new Error(DOMAIN_CODES.INVALID_REQUEST);
      const temporary = isTestSession(existing)
        ? undefined
        : await openTestChannel(target as EnvironmentTarget, await createDevice());
      const session = isTestSession(existing) ? existing : temporary!.session;
      const rpc = createDaemonRpcClient(session, { acceptServerStreams: false });
      const controller = new AbortController();
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(120_000)]);
      const { status, lines } = await openBotEvents(rpc, request.data.botId, signal);
      return {
        status,
        lines,
        close() {
          controller.abort();
          rpc.dispose();
          temporary?.session.close();
        },
      };
    },
  );
}
