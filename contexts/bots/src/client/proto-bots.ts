import { BotsService, createDaemonRpcClient, type DaemonRpcClient } from "@sigo/daemon-protocol";
import { openLocalSession, type Carrier } from "@sigo/secure-channel";

import {
  answerDecisionCardRequestSchema,
  BOT_API_PATHS,
  BOT_CONVERSATION_PROTOCOL_VERSION,
  botStreamRequestSchema,
  createBotRequestSchema,
  deleteBotRequestSchema,
  getBotDocumentRequestSchema,
  getBotRequestSchema,
  markBotReadRequestSchema,
  replyDecisionCardRequestSchema,
  saveBotDocumentRequestSchema,
  sendBotMessageRequestSchema,
  stopBotTurnRequestSchema,
  updateBotRequestSchema,
} from "../contract.ts";
import type { BotApiTransport } from "./bot-api-transport.ts";
import {
  decodeProtoAnswerDecisionCardResponse,
  decodeProtoCreateBotResponse,
  decodeProtoDeleteBotResponse,
  decodeProtoGetBotDocumentResponse,
  decodeProtoGetBotResponse,
  decodeProtoListBotsResponse,
  decodeProtoMarkBotReadResponse,
  decodeProtoReplyDecisionCardResponse,
  decodeProtoSaveBotDocumentResponse,
  decodeProtoSendBotMessageResponse,
  decodeProtoStopBotTurnResponse,
  decodeProtoStreamBotsEvent,
  decodeProtoUpdateBotResponse,
  mapBotRpcError,
  mapProtoBotErrorToHttpReply,
  type DecodedProtoBotStreamEvent,
} from "./proto-bots-codec.ts";
import { callProtoBotProofRoute } from "./proto-bots-proofs.ts";
import { callProtoBotSnapshotRoute, PROTO_BOT_SNAPSHOT_PATHS } from "./proto-bots-snapshots.ts";
import { callProtoBotTaskRoute } from "./proto-bots-tasks.ts";

export {
  decodeProtoGetProofDiffResponse,
  decodeProtoListDeliveryProofsResponse,
  decodeProtoOpenLivePreviewResponse,
  decodeProtoSubmitDeliveryProofResponse,
} from "./proto-bots-proofs.ts";

export {
  decodeProtoExportMigrationResponse,
  decodeProtoGetSnapshotKeyResponse,
  decodeProtoImportMigrationResponse,
  decodeProtoPublishSnapshotsResponse,
  PROTO_BOT_SNAPSHOT_PATHS,
} from "./proto-bots-snapshots.ts";

export {
  decodeProtoCorrectDelegatedAnswerResponse,
  decodeProtoCreateBotTaskResponse,
  decodeProtoGetBotInboxResponse,
  decodeProtoListBotTasksResponse,
  decodeProtoUpdateBotPolicyResponse,
  decodeProtoUpdateBotTaskResponse,
} from "./proto-bots-tasks.ts";

export {
  decodeProtoAnswerDecisionCardResponse,
  decodeProtoBotConversationItem,
  decodeProtoBotDocument,
  decodeProtoBotSummary,
  decodeProtoCreateBotResponse,
  decodeProtoDeleteBotResponse,
  decodeProtoGetBotDocumentResponse,
  decodeProtoGetBotResponse,
  decodeProtoListBotsResponse,
  decodeProtoMarkBotReadResponse,
  decodeProtoReplyDecisionCardResponse,
  decodeProtoSaveBotDocumentResponse,
  decodeProtoSendBotMessageResponse,
  decodeProtoStopBotTurnResponse,
  decodeProtoStreamBotsEvent,
  decodeProtoUpdateBotResponse,
  mapProtoBotErrorToHttpReply,
  ProtoBotRpcError,
  type DecodedProtoBotStreamEvent,
  type ProtoBotHttpReply,
} from "./proto-bots-codec.ts";

/** Bots unary paths served by `sigo.bots.v1.BotsService` in `sigo-runtime`. */
export const PROTO_BOT_PATHS: ReadonlySet<string> = new Set([
  BOT_API_PATHS.list,
  BOT_API_PATHS.create,
  BOT_API_PATHS.get,
  BOT_API_PATHS.update,
  BOT_API_PATHS.delete,
  BOT_API_PATHS.getDocument,
  BOT_API_PATHS.saveDocument,
  BOT_API_PATHS.message,
  BOT_API_PATHS.stop,
  BOT_API_PATHS.markRead,
  BOT_API_PATHS.answerDecision,
  BOT_API_PATHS.replyDecision,
  BOT_API_PATHS.listTasks,
  BOT_API_PATHS.createTask,
  BOT_API_PATHS.updateTask,
  BOT_API_PATHS.correctDelegated,
  BOT_API_PATHS.updatePolicy,
  BOT_API_PATHS.inbox,
  BOT_API_PATHS.submitDelivery,
  BOT_API_PATHS.listProofs,
  BOT_API_PATHS.getProofDiff,
  BOT_API_PATHS.openPreview,
  BOT_API_PATHS.wakePreview,
  ...PROTO_BOT_SNAPSHOT_PATHS,
]);

/** Invoke a unary `BotsService` Protobuf RPC corresponding to a `/api/bots/*` contract route. */
export async function callProtoBotRoute(
  rpc: DaemonRpcClient,
  path: string,
  body: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<unknown> {
  const callOptions = signal ? { signal } : undefined;
  try {
    if (path === BOT_API_PATHS.list) {
      const resp = await rpc.unary(BotsService.method.listBots, {}, callOptions);
      return decodeProtoListBotsResponse(resp);
    }
    if (path === BOT_API_PATHS.create) {
      const req = createBotRequestSchema.parse(body);
      const resp = await rpc.unary(
        BotsService.method.createBot,
        {
          name: req.name,
          preset: req.preset,
          avatar: { seed: req.avatar.seed, tone: req.avatar.tone },
          responsibility: req.responsibility ?? "",
          runtime: req.runtime ?? "local",
          agentDriver: req.agentDriver ?? "claude-code",
          ...(req.imports && {
            imports: {
              soul: req.imports.soul ?? "",
              memory: req.imports.memory ?? "",
              agents: req.imports.agents ?? "",
            },
          }),
        },
        callOptions,
      );
      return decodeProtoCreateBotResponse(resp);
    }
    if (path === BOT_API_PATHS.get) {
      const req = getBotRequestSchema.parse(body);
      const resp = await rpc.unary(
        BotsService.method.getBot,
        {
          botId: req.botId,
          protocolVersion: req.protocolVersion ?? BOT_CONVERSATION_PROTOCOL_VERSION,
        },
        callOptions,
      );
      return decodeProtoGetBotResponse(resp);
    }
    if (path === BOT_API_PATHS.update) {
      const req = updateBotRequestSchema.parse(body);
      const resp = await rpc.unary(
        BotsService.method.updateBot,
        {
          botId: req.botId,
          action: req.action,
          name: req.name ?? "",
        },
        callOptions,
      );
      return decodeProtoUpdateBotResponse(resp);
    }
    if (path === BOT_API_PATHS.delete) {
      const req = deleteBotRequestSchema.parse(body);
      const resp = await rpc.unary(BotsService.method.deleteBot, { botId: req.botId }, callOptions);
      return decodeProtoDeleteBotResponse(resp);
    }
    if (path === BOT_API_PATHS.getDocument) {
      const req = getBotDocumentRequestSchema.parse(body);
      const resp = await rpc.unary(
        BotsService.method.getBotDocument,
        { botId: req.botId, kind: req.kind },
        callOptions,
      );
      return decodeProtoGetBotDocumentResponse(resp);
    }
    if (path === BOT_API_PATHS.saveDocument) {
      const req = saveBotDocumentRequestSchema.parse(body);
      const resp = await rpc.unary(
        BotsService.method.saveBotDocument,
        { botId: req.botId, kind: req.kind, content: req.content },
        callOptions,
      );
      return decodeProtoSaveBotDocumentResponse(resp);
    }
    if (path === BOT_API_PATHS.message) {
      const req = sendBotMessageRequestSchema.parse(body);
      const resp = await rpc.unary(
        BotsService.method.sendBotMessage,
        {
          botId: req.botId,
          text: req.text,
          operationId: req.operationId,
          untrustedSource: req.untrustedSource ?? "",
        },
        callOptions,
      );
      return decodeProtoSendBotMessageResponse(resp);
    }
    if (path === BOT_API_PATHS.stop) {
      const req = stopBotTurnRequestSchema.parse(body);
      const resp = await rpc.unary(
        BotsService.method.stopBotTurn,
        { botId: req.botId, turnId: req.turnId },
        callOptions,
      );
      return decodeProtoStopBotTurnResponse(resp);
    }
    if (path === BOT_API_PATHS.markRead) {
      const req = markBotReadRequestSchema.parse(body);
      const resp = await rpc.unary(
        BotsService.method.markBotRead,
        { botId: req.botId, readSeq: req.readSeq },
        callOptions,
      );
      return decodeProtoMarkBotReadResponse(resp);
    }
    if (path === BOT_API_PATHS.answerDecision) {
      const req = answerDecisionCardRequestSchema.parse(body);
      const resp = await rpc.unary(
        BotsService.method.answerDecisionCard,
        {
          botId: req.botId,
          cardId: req.cardId,
          expectedVersion: req.expectedVersion,
          answerJson: JSON.stringify(req.answer),
          deviceLabel: req.deviceLabel ?? "",
        },
        callOptions,
      );
      return decodeProtoAnswerDecisionCardResponse(resp);
    }
    if (path === BOT_API_PATHS.replyDecision) {
      const req = replyDecisionCardRequestSchema.parse(body);
      const deviceLabel = typeof body.deviceLabel === "string" ? body.deviceLabel : "";
      const resp = await rpc.unary(
        BotsService.method.replyDecisionCard,
        {
          botId: req.botId,
          cardId: req.cardId,
          text: req.text,
          operationId: req.operationId,
          deviceLabel,
        },
        callOptions,
      );
      return decodeProtoReplyDecisionCardResponse(resp);
    }
    const taskOutcome = await callProtoBotTaskRoute(rpc, path, body, signal);
    if (taskOutcome.matched) {
      return taskOutcome.result;
    }
    const proofOutcome = await callProtoBotProofRoute(rpc, path, body, signal);
    if (proofOutcome.matched) {
      return proofOutcome.result;
    }
    const snapshotOutcome = await callProtoBotSnapshotRoute(rpc, path, body, signal);
    if (snapshotOutcome.matched) {
      return snapshotOutcome.result;
    }
  } catch (error) {
    mapBotRpcError(path, error);
  }
  throw new Error(`Unsupported proto Bot route: ${path}`);
}

/** Stream live `BotStreamEvent` frames from `BotsService/StreamBots`. */
export async function* streamProtoBots(
  rpc: DaemonRpcClient,
  body: Record<string, unknown>,
  signal?: AbortSignal,
): AsyncGenerator<DecodedProtoBotStreamEvent> {
  const req = botStreamRequestSchema.parse(body);
  const callOptions = signal ? { signal } : undefined;
  try {
    for await (const frame of rpc.serverStream(
      BotsService.method.streamBots,
      {
        botId: req.botId ?? "",
        protocolVersion: req.protocolVersion ?? BOT_CONVERSATION_PROTOCOL_VERSION,
      },
      callOptions,
    )) {
      yield decodeProtoStreamBotsEvent(frame);
    }
  } catch (error) {
    if (signal?.aborted) return;
    mapBotRpcError(BOT_API_PATHS.stream, error);
  }
}

/** Open a Web `Response` streaming NDJSON `BotStreamEvent` lines over `BotsService/StreamBots`. */
export async function openProtoBotStreamResponse(
  rpc: DaemonRpcClient,
  body: Record<string, unknown>,
  signal: AbortSignal | undefined,
  onClose: () => void,
): Promise<Response> {
  const parsed = botStreamRequestSchema.safeParse(body);
  if (!parsed.success) {
    onClose();
    return Response.json({ error: "invalid_request" }, { status: 400 });
  }
  const controller = new AbortController();
  const active = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
  const iterator = streamProtoBots(rpc, body, active)[Symbol.asyncIterator]();

  // Pull the first snapshot frame before committing HTTP 200 so 404/409/401/503 map cleanly.
  let firstEvent: DecodedProtoBotStreamEvent;
  try {
    const first = await iterator.next();
    if (first.done) {
      onClose();
      return Response.json({ error: "runtime_unavailable" }, { status: 503 });
    }
    firstEvent = first.value;
  } catch (error) {
    onClose();
    const reply = mapProtoBotErrorToHttpReply(error);
    return Response.json(reply.body, { status: reply.status });
  }

  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(sink) {
      sink.enqueue(encoder.encode(`${JSON.stringify(firstEvent)}\n`));
      void (async () => {
        try {
          while (!active.aborted) {
            const next = await iterator.next();
            if (next.done) break;
            sink.enqueue(encoder.encode(`${JSON.stringify(next.value)}\n`));
          }
        } catch {
          // Stream cancelled or daemon closed.
        } finally {
          onClose();
          try {
            sink.close();
          } catch {
            // Stream already closed.
          }
        }
      })();
    },
    cancel() {
      controller.abort();
      onClose();
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      "Content-Type": "application/x-ndjson",
      "Cache-Control": "no-store, no-transform",
    },
  });
}

/**
 * Create a `BotApiTransport` routing Bots CRUD, Materials, chat turns, decisions, and live stream
 * over `BotsService` Protobuf RPCs while delegating not-yet-ported Bot routes to `fallback`.
 */
export function createProtoBotTransport(
  openCarrier: (signal?: AbortSignal) => Carrier | Promise<Carrier>,
  fallback: BotApiTransport,
): BotApiTransport {
  return {
    async postJson(path, body, signal) {
      if (!PROTO_BOT_PATHS.has(path)) {
        return fallback.postJson(path, body, signal);
      }
      const carrier = await openCarrier(signal);
      const session = await openLocalSession(carrier, "initiator");
      const rpc = createDaemonRpcClient(session, { acceptServerStreams: false });
      try {
        return await callProtoBotRoute(rpc, path, body, signal);
      } finally {
        rpc.dispose();
        session.close();
      }
    },
    async openStream(path, body, signal) {
      if (path !== BOT_API_PATHS.stream) {
        return fallback.openStream(path, body, signal);
      }
      const carrier = await openCarrier(signal);
      const session = await openLocalSession(carrier, "initiator");
      const rpc = createDaemonRpcClient(session, { acceptServerStreams: false });
      let closed = false;
      const cleanup = () => {
        if (closed) return;
        closed = true;
        rpc.dispose();
        session.close();
      };
      return openProtoBotStreamResponse(rpc, body, signal, cleanup);
    },
  };
}
