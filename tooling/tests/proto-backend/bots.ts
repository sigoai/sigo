import { z } from "zod";

import {
  answerDecisionCard,
  correctDelegatedAnswer,
  createBot,
  createBotTask,
  deleteBot,
  getBot,
  getBotDocument,
  getProofDiff,
  listBotInbox,
  listBots,
  listBotTasks,
  listDeliveryProofs,
  markBotRead,
  openLivePreview,
  replyDecisionCard,
  saveBotDocument,
  sendBotMessage,
  stopBotTurn,
  streamBots,
  submitDeliveryProof,
  updateBot,
  updateBotPolicy,
  updateBotTask,
  wakeLivePreview,
} from "../../../contexts/bots/src/client.ts";
import {
  answerDecisionCardRequestSchema,
  BOT_CONVERSATION_PROTOCOL_VERSION,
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
  type BotStreamEvent,
} from "../../../contexts/bots/src/contract.ts";
import {
  BotsService,
  createDaemonRpcClient,
  INVALID_REQUEST_DOMAIN_CODE,
  type DaemonRpcClient,
} from "../../../packages/daemon-protocol/src/index.ts";
import { createDevice, openTestChannel, type EnvironmentTarget } from "../environment-client.ts";
import { botErrorResponse } from "./bot-errors.ts";
import type { ProtoBackendRegistry } from "./registry.ts";
import { BOT_API_PATHS } from "./test-paths.ts";
import { isTestSession, registerTypedDeviceRoutes } from "./typed-device-routes.ts";
import { registerTypedRoutes, typedRoute } from "./typed-routes.ts";

const anyBody = z.unknown();

const BOT_ROUTES = {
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
      return { ...(await getBot(rpc, botId, signal)), protocolVersion };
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
    (rpc, { botId, readSeq }, signal) => markBotRead(rpc, botId, readSeq, signal),
  ),
  [BOT_API_PATHS.answerDecision]: typedRoute(answerDecisionCardRequestSchema, answerDecisionCard),
  [BOT_API_PATHS.replyDecision]: typedRoute(replyDecisionCardRequestSchema, replyDecisionCard),
  [BOT_API_PATHS.listTasks]: typedRoute(listBotTasksRequestSchema, (rpc, { botId }, signal) =>
    listBotTasks(rpc, botId, signal),
  ),
  [BOT_API_PATHS.createTask]: typedRoute(createBotTaskRequestSchema, createBotTask),
  [BOT_API_PATHS.updateTask]: typedRoute(updateBotTaskRequestSchema, updateBotTask),
  [BOT_API_PATHS.correctDelegated]: typedRoute(
    correctDelegatedAnswerRequestSchema,
    correctDelegatedAnswer,
  ),
  [BOT_API_PATHS.updatePolicy]: typedRoute(updateBotPolicyRequestSchema, updateBotPolicy),
  [BOT_API_PATHS.inbox]: typedRoute(anyBody, (rpc, _body, signal) => listBotInbox(rpc, signal)),
  [BOT_API_PATHS.submitDelivery]: typedRoute(submitDeliveryProofRequestSchema, submitDeliveryProof),
  [BOT_API_PATHS.listProofs]: typedRoute(
    listDeliveryProofsRequestSchema,
    (rpc, { botId, taskId }, signal) => listDeliveryProofs(rpc, botId, taskId, signal),
  ),
  [BOT_API_PATHS.getProofDiff]: typedRoute(getProofDiffRequestSchema, getProofDiff),
  [BOT_API_PATHS.openPreview]: typedRoute(openLivePreviewRequestSchema, openLivePreview),
  [BOT_API_PATHS.wakePreview]: typedRoute(
    openLivePreviewRequestSchema,
    (rpc, { botId, proofId }, signal) => wakeLivePreview(rpc, botId, proofId, signal),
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
      if (!request.success) throw new Error(INVALID_REQUEST_DOMAIN_CODE);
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
