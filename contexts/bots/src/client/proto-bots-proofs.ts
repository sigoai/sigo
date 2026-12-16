import {
  BotsService,
  type DaemonRpcClient,
  type GetProofDiffResponse as ProtoGetProofDiffResponse,
  type ListDeliveryProofsResponse as ProtoListDeliveryProofsResponse,
  type OpenLivePreviewResponse as ProtoOpenLivePreviewResponse,
  type SubmitDeliveryProofResponse as ProtoSubmitDeliveryProofResponse,
  type WakeLivePreviewResponse,
} from "@sigo/daemon-protocol";

import {
  BOT_API_PATHS,
  botDecisionCardViewSchema,
  botDeliveryProofSchema,
  botProofFileChangeSchema,
  botTaskSchema,
  getProofDiffRequestSchema,
  getProofDiffResponseSchema,
  listDeliveryProofsRequestSchema,
  listDeliveryProofsResponseSchema,
  openLivePreviewRequestSchema,
  openLivePreviewResponseSchema,
  submitDeliveryProofRequestSchema,
  submitDeliveryProofResponseSchema,
  type GetProofDiffResponse,
  type ListDeliveryProofsResponse,
  type OpenLivePreviewResponse,
  type SubmitDeliveryProofResponse,
} from "../contract.ts";
import { BotConversationError } from "./bot-conversation-protocol.ts";
import { decodeProtoBotSummary } from "./proto-bots-codec.ts";

function parseJsonOrThrow(raw: string): unknown {
  if (!raw || raw.trim().length === 0) {
    throw new BotConversationError("invalid_response");
  }
  return JSON.parse(raw) as unknown;
}

export function decodeProtoSubmitDeliveryProofResponse(
  proto: ProtoSubmitDeliveryProofResponse,
): SubmitDeliveryProofResponse {
  if (!proto.bot) {
    throw new BotConversationError("invalid_response");
  }
  return submitDeliveryProofResponseSchema.parse({
    proof: botDeliveryProofSchema.parse(parseJsonOrThrow(proto.proofJson)),
    card: botDecisionCardViewSchema.parse(parseJsonOrThrow(proto.cardJson)),
    task: botTaskSchema.parse(parseJsonOrThrow(proto.taskJson)),
    bot: decodeProtoBotSummary(proto.bot),
  });
}

export function decodeProtoListDeliveryProofsResponse(
  proto: ProtoListDeliveryProofsResponse,
): ListDeliveryProofsResponse {
  return listDeliveryProofsResponseSchema.parse({
    proofs: proto.proofsJson
      .filter((raw) => raw.trim().length > 0)
      .map((raw) => botDeliveryProofSchema.parse(JSON.parse(raw) as unknown)),
  });
}

export function decodeProtoGetProofDiffResponse(
  proto: ProtoGetProofDiffResponse,
): GetProofDiffResponse {
  return getProofDiffResponseSchema.parse({
    proofId: proto.proofId,
    taskNumber: proto.taskNumber,
    title: proto.title,
    additions: proto.additions,
    deletions: proto.deletions,
    totalFiles: proto.totalFiles,
    files: proto.filesJson
      .filter((raw) => raw.trim().length > 0)
      .map((raw) => botProofFileChangeSchema.parse(JSON.parse(raw) as unknown)),
  });
}

export function decodeProtoOpenLivePreviewResponse(
  proto: ProtoOpenLivePreviewResponse | WakeLivePreviewResponse,
): OpenLivePreviewResponse {
  if (proto.ok) {
    return openLivePreviewResponseSchema.parse({
      ok: true,
      proofId: proto.proofId,
      title: proto.title,
      state: "ready",
      grantToken: proto.grantToken,
      redeemPath: proto.redeemPath,
      ...(proto.previewOrigin.length > 0 && { previewOrigin: proto.previewOrigin }),
      expiresAt: proto.expiresAt,
    });
  }
  return openLivePreviewResponseSchema.parse({
    ok: false,
    reason: proto.reason || "not_found",
    ...(proto.note.length > 0 && { note: proto.note }),
  });
}

/** Dispatch Bot Delivery Proof and Live Preview unary RPCs over `BotsService`. */
export async function callProtoBotProofRoute(
  rpc: DaemonRpcClient,
  path: string,
  body: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<{ readonly matched: true; readonly result: unknown } | { readonly matched: false }> {
  const callOptions = signal ? { signal } : undefined;
  if (path === BOT_API_PATHS.submitDelivery) {
    const req = submitDeliveryProofRequestSchema.parse(body);
    const { botId, taskId, ...rest } = req;
    const resp = await rpc.unary(
      BotsService.method.submitDeliveryProof,
      {
        botId,
        taskId,
        payloadJson: JSON.stringify(rest),
      },
      callOptions,
    );
    return { matched: true, result: decodeProtoSubmitDeliveryProofResponse(resp) };
  }
  if (path === BOT_API_PATHS.listProofs) {
    const req = listDeliveryProofsRequestSchema.parse(body);
    const resp = await rpc.unary(
      BotsService.method.listDeliveryProofs,
      {
        botId: req.botId,
        taskId: req.taskId ?? "",
      },
      callOptions,
    );
    return { matched: true, result: decodeProtoListDeliveryProofsResponse(resp) };
  }
  if (path === BOT_API_PATHS.getProofDiff) {
    const req = getProofDiffRequestSchema.parse(body);
    const resp = await rpc.unary(
      BotsService.method.getProofDiff,
      {
        botId: req.botId,
        proofId: req.proofId,
        filePath: req.filePath ?? "",
      },
      callOptions,
    );
    return { matched: true, result: decodeProtoGetProofDiffResponse(resp) };
  }
  if (path === BOT_API_PATHS.openPreview) {
    const req = openLivePreviewRequestSchema.parse(body);
    const resp = await rpc.unary(
      BotsService.method.openLivePreview,
      {
        botId: req.botId,
        proofId: req.proofId,
        wake: req.wake ?? false,
      },
      callOptions,
    );
    return { matched: true, result: decodeProtoOpenLivePreviewResponse(resp) };
  }
  if (path === BOT_API_PATHS.wakePreview) {
    const req = openLivePreviewRequestSchema.parse(body);
    const resp = await rpc.unary(
      BotsService.method.wakeLivePreview,
      {
        botId: req.botId,
        proofId: req.proofId,
      },
      callOptions,
    );
    return { matched: true, result: decodeProtoOpenLivePreviewResponse(resp) };
  }
  return { matched: false };
}
