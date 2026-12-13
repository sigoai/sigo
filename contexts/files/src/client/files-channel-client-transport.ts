import { encodeFilesFrame } from "../contract.ts";
import { failWatches, setState } from "./files-channel-client-control.ts";
import { FilesClientError } from "./files-channel-client-types.ts";
import type {
  FilesChannelClientContext,
  FilesClientErrorCode,
} from "./files-channel-client-types.ts";

// Transport lifecycle, backpressure pumping, and reconnect scheduling (ADR-0038, SIGO-420).

export function clearReconnectTimer(ctx: FilesChannelClientContext): void {
  if (ctx.reconnectTimer !== undefined) {
    clearTimeout(ctx.reconnectTimer);
    ctx.reconnectTimer = undefined;
  }
}

export function pump(ctx: FilesChannelClientContext): void {
  if (!ctx.ready || !ctx.transport || ctx.disposed) return;
  const limit = Math.min(ctx.configuredMax, ctx.negotiatedMax);
  while (ctx.inFlight.size < limit && ctx.queue.length > 0) {
    const next = ctx.queue.shift();
    if (!next) break;
    if (next.signal?.aborted) {
      next.cleanupAbort();
      next.reject(new FilesClientError("cancelled", "Operation cancelled."));
      continue;
    }
    ctx.inFlight.set(next.id, next);
    try {
      ctx.transport.send(encodeFilesFrame(next.header));
    } catch {
      ctx.inFlight.delete(next.id);
      next.cleanupAbort();
      next.reject(new FilesClientError("disconnected", "Failed to send Files channel frame."));
    }
  }
}

export function failInFlight(
  ctx: FilesChannelClientContext,
  code: FilesClientErrorCode,
  message: string,
): void {
  for (const op of ctx.inFlight.values()) {
    op.cleanupAbort();
    op.reject(new FilesClientError(code, message));
  }
  ctx.inFlight.clear();
}

export function failQueue(
  ctx: FilesChannelClientContext,
  code: FilesClientErrorCode,
  message: string,
): void {
  while (ctx.queue.length > 0) {
    const op = ctx.queue.shift();
    if (!op) break;
    op.cleanupAbort();
    op.reject(new FilesClientError(code, message));
  }
}

export function handleTransportClose(ctx: FilesChannelClientContext, seq: number): void {
  if (seq !== ctx.connectionSeq) return;
  ctx.transport = undefined;
  ctx.ready = false;
  failInFlight(ctx, "disconnected", "Files channel disconnected.");

  if (ctx.disposed) {
    setState(ctx, { status: "closed", endReason: ctx.store.getState().endReason });
    return;
  }

  const endReason = ctx.store.getState().endReason;
  if (endReason === "access_revoked" || endReason === "protocol_error") {
    failQueue(ctx, "disconnected", `Files channel ended (${endReason}).`);
    failWatches(ctx, "disconnected", `Files channel ended (${endReason}).`);
    setState(ctx, { status: "closed", endReason });
    return;
  }

  // Prepare active watches for re-subscription with fresh wire ids on next `hello`.
  ctx.watchesByWireId.clear();
  for (const watch of ctx.activeWatches) {
    watch.sentOnWire = false;
    watch.acknowledged = false;
    watch.wireId = ctx.nextId++;
  }

  if (ctx.queue.length > 0 || ctx.activeWatches.size > 0) {
    setState(ctx, { status: "reconnecting", endReason });
    scheduleReconnect(ctx);
  } else {
    setState(ctx, { status: "idle", endReason });
  }
}

export function scheduleReconnect(ctx: FilesChannelClientContext): void {
  if (ctx.disposed || ctx.reconnectTimer !== undefined) return;
  const delay = Math.min(ctx.reconnectBaseMs * 2 ** ctx.reconnectAttempt, ctx.reconnectMaxMs);
  ctx.reconnectAttempt += 1;
  ctx.reconnectTimer = setTimeout(() => {
    ctx.reconnectTimer = undefined;
    if (!ctx.disposed && !ctx.transport && (ctx.queue.length > 0 || ctx.activeWatches.size > 0)) {
      ctx.ensureConnected();
    }
  }, delay);
}
