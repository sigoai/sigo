import {
  BotsService,
  LivePreviewService,
  type DaemonRpcClient,
  type GetProofDiffResponse as ProtoGetProofDiffResponse,
  type ListDeliveryProofsResponse as ProtoListDeliveryProofsResponse,
  type OpenLivePreviewResponse as ProtoOpenLivePreviewResponse,
  type SubmitDeliveryProofResponse as ProtoSubmitDeliveryProofResponse,
  type WakeLivePreviewResponse,
} from "@sigo/daemon-protocol";

import {
  botDecisionCardViewSchema,
  botDeliveryProofSchema,
  botProofFileChangeSchema,
  botTaskSchema,
  openLivePreviewResponseSchema,
  type GetProofDiffResponse,
  type ListDeliveryProofsResponse,
  type OpenLivePreviewResponse,
  type SubmitDeliveryProofResponse,
  type GetProofDiffRequest,
  type OpenLivePreviewRequest,
  type SubmitDeliveryProofRequest,
} from "../contract.ts";
import { BotConversationError } from "./bot-conversation-protocol.ts";
import { decodeBotSummary } from "./bots-codec.ts";

function parseJsonOrThrow(raw: string): unknown {
  if (!raw || raw.trim().length === 0) {
    throw new BotConversationError("invalid_response");
  }
  return JSON.parse(raw) as unknown;
}

export function decodeSubmitDeliveryProofResponse(
  proto: ProtoSubmitDeliveryProofResponse,
): SubmitDeliveryProofResponse {
  if (!proto.bot) {
    throw new BotConversationError("invalid_response");
  }
  return {
    proof: botDeliveryProofSchema.parse(parseJsonOrThrow(proto.proofJson)),
    card: botDecisionCardViewSchema.parse(parseJsonOrThrow(proto.cardJson)),
    task: botTaskSchema.parse(parseJsonOrThrow(proto.taskJson)),
    bot: decodeBotSummary(proto.bot),
  };
}

export function decodeListDeliveryProofsResponse(
  proto: ProtoListDeliveryProofsResponse,
): ListDeliveryProofsResponse {
  return {
    proofs: proto.proofsJson
      .filter((raw) => raw.trim().length > 0)
      .map((raw) => botDeliveryProofSchema.parse(JSON.parse(raw) as unknown)),
  };
}

export function decodeGetProofDiffResponse(proto: ProtoGetProofDiffResponse): GetProofDiffResponse {
  return {
    proofId: proto.proofId,
    taskNumber: proto.taskNumber,
    title: proto.title,
    additions: proto.additions,
    deletions: proto.deletions,
    totalFiles: proto.totalFiles,
    files: proto.filesJson
      .filter((raw) => raw.trim().length > 0)
      .map((raw) => botProofFileChangeSchema.parse(JSON.parse(raw) as unknown)),
  };
}

export function decodeOpenLivePreviewResponse(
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

export async function submitDeliveryProof(
  rpc: DaemonRpcClient,
  { botId, taskId, ...payload }: SubmitDeliveryProofRequest,
  signal?: AbortSignal,
): Promise<SubmitDeliveryProofResponse> {
  const reply = await rpc.unary(
    BotsService.method.submitDeliveryProof,
    {
      botId,
      taskId,
      payloadJson: JSON.stringify(payload),
    },
    signal && { signal },
  );
  return decodeSubmitDeliveryProofResponse(reply);
}

export async function listDeliveryProofs(
  rpc: DaemonRpcClient,
  botId: string,
  taskId?: string,
  signal?: AbortSignal,
): Promise<ListDeliveryProofsResponse> {
  const reply = await rpc.unary(
    BotsService.method.listDeliveryProofs,
    {
      botId,
      taskId: taskId ?? "",
    },
    signal && { signal },
  );
  return decodeListDeliveryProofsResponse(reply);
}

export async function getProofDiff(
  rpc: DaemonRpcClient,
  request: GetProofDiffRequest,
  signal?: AbortSignal,
): Promise<GetProofDiffResponse> {
  const reply = await rpc.unary(
    BotsService.method.getProofDiff,
    {
      botId: request.botId,
      proofId: request.proofId,
      filePath: request.filePath ?? "",
    },
    signal && { signal },
  );
  return decodeGetProofDiffResponse(reply);
}

export async function openLivePreview(
  rpc: DaemonRpcClient,
  request: OpenLivePreviewRequest,
  signal?: AbortSignal,
): Promise<OpenLivePreviewResponse> {
  const reply = await rpc.unary(
    LivePreviewService.method.openLivePreview,
    {
      botId: request.botId,
      proofId: request.proofId,
      wake: request.wake ?? false,
    },
    signal && { signal },
  );
  return decodeOpenLivePreviewResponse(reply);
}

export async function wakeLivePreview(
  rpc: DaemonRpcClient,
  botId: string,
  proofId: string,
  signal?: AbortSignal,
): Promise<OpenLivePreviewResponse> {
  const reply = await rpc.unary(
    LivePreviewService.method.wakeLivePreview,
    {
      botId,
      proofId,
    },
    signal && { signal },
  );
  return decodeOpenLivePreviewResponse(reply);
}
