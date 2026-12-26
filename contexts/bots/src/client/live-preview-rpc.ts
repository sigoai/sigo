import {
  LivePreviewService,
  type DaemonRpcClient,
  type OpenLivePreviewResponse as ProtoOpenLivePreviewResponse,
  type WakeLivePreviewResponse,
} from "@sigo/daemon-protocol";

import {
  openLivePreviewResponseSchema,
  type OpenLivePreviewRequest,
  type OpenLivePreviewResponse,
} from "../contract.ts";

export function decodeOpenLivePreviewResponse(
  proto: ProtoOpenLivePreviewResponse | WakeLivePreviewResponse,
): OpenLivePreviewResponse {
  if (proto.ok) {
    return openLivePreviewResponseSchema.parse({
      ok: true,
      attemptId: proto.proofId,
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

export async function openLivePreview(
  rpc: DaemonRpcClient,
  request: OpenLivePreviewRequest,
  signal?: AbortSignal,
): Promise<OpenLivePreviewResponse> {
  const reply = await rpc.unary(
    LivePreviewService.method.openLivePreview,
    {
      botId: request.botId,
      proofId: request.attemptId,
      wake: request.wake ?? false,
    },
    signal && { signal },
  );
  return decodeOpenLivePreviewResponse(reply);
}

export async function wakeLivePreview(
  rpc: DaemonRpcClient,
  botId: string,
  attemptId: string,
  signal?: AbortSignal,
): Promise<OpenLivePreviewResponse> {
  const reply = await rpc.unary(
    LivePreviewService.method.wakeLivePreview,
    {
      botId,
      proofId: attemptId,
    },
    signal && { signal },
  );
  return decodeOpenLivePreviewResponse(reply);
}
