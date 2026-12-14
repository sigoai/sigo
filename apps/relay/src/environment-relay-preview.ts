import {
  previewProxyResponseSchema,
  RELAY_PREVIEW_REQUEST,
  RELAY_PREVIEW_RESPONSE,
  type PreviewProxyRequest,
  type PreviewProxyResponse,
} from "@sigo/cloud-environments/contract";

import type { CompanionConnection } from "./environment-relay-connection.ts";

// Live Preview request/response forwarding between the Worker and the Host daemon, correlated by request id.

export interface PendingPreview {
  readonly resolve: (value: PreviewProxyResponse | null) => void;
  readonly timer: ReturnType<typeof setTimeout>;
  readonly socket: WebSocket;
}

export function proxyPreviewRequest(
  pendingPreviews: Map<string, PendingPreview>,
  hostDaemon: [WebSocket, CompanionConnection] | undefined,
  input: Omit<PreviewProxyRequest, "requestId">,
): Promise<PreviewProxyResponse | null> {
  if (!hostDaemon) return Promise.resolve(null);
  const requestId = crypto.randomUUID();
  const payload: PreviewProxyRequest = {
    requestId,
    method: input.method,
    path: input.path,
    ...(input.cookie !== undefined && { cookie: input.cookie }),
    ...(input.accept !== undefined && { accept: input.accept }),
  };

  return new Promise<PreviewProxyResponse | null>((resolve) => {
    const timer = setTimeout(() => {
      pendingPreviews.delete(requestId);
      resolve(null);
    }, 15_000);
    pendingPreviews.set(requestId, { resolve, timer, socket: hostDaemon[0] });
    try {
      hostDaemon[0].send(RELAY_PREVIEW_REQUEST + JSON.stringify(payload));
    } catch {
      clearTimeout(timer);
      pendingPreviews.delete(requestId);
      resolve(null);
    }
  });
}

/** Resolves a Host daemon preview response if the frame matches; returns whether the frame was consumed. */
export function settlePendingPreview(
  pendingPreviews: Map<string, PendingPreview>,
  socket: WebSocket,
  message: ArrayBuffer | string,
): boolean {
  if (typeof message !== "string" || !message.startsWith(RELAY_PREVIEW_RESPONSE)) return false;
  const rawJson = message.slice(RELAY_PREVIEW_RESPONSE.length);
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(rawJson);
  } catch {
    return true;
  }
  const parsed = previewProxyResponseSchema.safeParse(parsedJson);
  if (!parsed.success) return true;
  const pending = pendingPreviews.get(parsed.data.requestId);
  if (pending?.socket !== socket) return true;
  clearTimeout(pending.timer);
  pendingPreviews.delete(parsed.data.requestId);
  pending.resolve(parsed.data);
  return true;
}
