import { encodeFilesFrame } from "../contract.ts";
import type {
  FilesChangesSnapshot,
  FilesRequestHeader,
  FilesResponseHeader,
  FilesWatchEvent,
} from "../contract.ts";
import { insertQueued, sendWatchSub, syncWatchingRoots } from "./files-channel-client-control.ts";
import { pump } from "./files-channel-client-transport.ts";
import { FilesClientError } from "./files-channel-client-types.ts";
import type {
  ActiveWatch,
  FilesChannelClientContext,
  FilesRequestOptions,
  FilesWatchOptions,
  QueuedOp,
} from "./files-channel-client-types.ts";

// Queued request and watch subscription submission for the Files channel client (ADR-0038, SIGO-420).

export function enqueueOp<TResult>(
  ctx: FilesChannelClientContext,
  buildHeader: (
    id: number,
  ) => Exclude<
    FilesRequestHeader,
    { op: "cancel" | "watch" | "changes.watch" | "visibility" | "open_files" }
  >,
  requestOptions: FilesRequestOptions | undefined,
  buildHandlers: (
    resolve: (value: TResult) => void,
  ) => Pick<QueuedOp, "resolve" | "stream" | "diffStream" | "searchStream">,
): Promise<TResult> {
  if (ctx.disposed || ctx.store.getState().status === "closed") {
    return Promise.reject(new FilesClientError("disconnected", "Files channel client is closed."));
  }
  const signal = requestOptions?.signal;
  if (signal?.aborted) {
    return Promise.reject(new FilesClientError("cancelled", "Operation cancelled."));
  }
  const id = ctx.nextId++;
  const priority = requestOptions?.priority ?? "pane";
  const header = buildHeader(id);

  return new Promise<TResult>((resolve, reject) => {
    const onAbort = () => {
      const queuedIndex = ctx.queue.findIndex((item) => item.id === id);
      if (queuedIndex >= 0) {
        const [removed] = ctx.queue.splice(queuedIndex, 1);
        removed?.cleanupAbort();
        reject(new FilesClientError("cancelled", "Operation cancelled."));
        return;
      }
      const active = ctx.inFlight.get(id);
      if (active) {
        ctx.inFlight.delete(id);
        active.cleanupAbort();
        if (ctx.ready && ctx.transport) {
          try {
            ctx.transport.send(encodeFilesFrame({ id: 0, op: "cancel", targetId: id }));
          } catch {
            // Transport already closed; ignore cancel send failure.
          }
        }
        reject(new FilesClientError("cancelled", "Operation cancelled."));
        pump(ctx);
      }
    };

    signal?.addEventListener("abort", onAbort, { once: true });
    const cleanupAbort = () => {
      signal?.removeEventListener("abort", onAbort);
    };

    insertQueued(ctx, {
      id,
      priority,
      header,
      signal,
      cleanupAbort,
      ...buildHandlers(resolve),
      reject,
    });

    if (ctx.ready && ctx.transport) {
      pump(ctx);
    } else {
      ctx.ensureConnected();
    }
  });
}

export function enqueue(
  ctx: FilesChannelClientContext,
  buildHeader: (
    id: number,
  ) => Exclude<
    FilesRequestHeader,
    { op: "cancel" | "watch" | "changes.watch" | "visibility" | "open_files" }
  >,
  requestOptions?: FilesRequestOptions,
): Promise<FilesResponseHeader> {
  return enqueueOp<FilesResponseHeader>(ctx, buildHeader, requestOptions, (resolve) => ({
    resolve,
  }));
}

export function startSubscription(
  ctx: FilesChannelClientContext,
  op: "watch" | "changes.watch",
  root: string,
  handlers: {
    readonly onEvent?: ((event: FilesWatchEvent) => void) | undefined;
    readonly onSnapshot?: ((snapshot: FilesChangesSnapshot) => void) | undefined;
  },
  watchOptions?: FilesWatchOptions,
): Promise<() => void> {
  if (ctx.disposed || ctx.store.getState().status === "closed") {
    return Promise.reject(new FilesClientError("disconnected", "Files channel client is closed."));
  }
  const signal = watchOptions?.signal;
  if (signal?.aborted) {
    return Promise.reject(new FilesClientError("cancelled", "Operation cancelled."));
  }

  return new Promise<() => void>((resolve, reject) => {
    const wireId = ctx.nextId++;

    const unsubscribe = (): void => {
      if (watch.disposed) return;
      watch.disposed = true;
      watch.cleanupAbort();
      ctx.activeWatches.delete(watch);
      ctx.watchesByWireId.delete(watch.wireId);
      syncWatchingRoots(ctx);
      if (watch.sentOnWire && ctx.ready && ctx.transport) {
        try {
          ctx.transport.send(encodeFilesFrame({ id: 0, op: "cancel", targetId: watch.wireId }));
        } catch {
          // Transport already closed; ignore cancel send failure.
        }
      }
      if (!watch.settled && watch.rejectInitial) {
        watch.settled = true;
        const rej = watch.rejectInitial;
        watch.resolveInitial = undefined;
        watch.rejectInitial = undefined;
        rej(new FilesClientError("cancelled", "Operation cancelled."));
      }
    };

    const onAbort = (): void => {
      unsubscribe();
    };
    signal?.addEventListener("abort", onAbort, { once: true });

    const watch: ActiveWatch = {
      wireId,
      op,
      root,
      ...(handlers.onEvent ? { onEvent: handlers.onEvent } : {}),
      ...(handlers.onSnapshot ? { onSnapshot: handlers.onSnapshot } : {}),
      acknowledged: false,
      onReconnect: watchOptions?.onReconnect,
      sentOnWire: false,
      settled: false,
      disposed: false,
      cleanupAbort: () => {
        signal?.removeEventListener("abort", onAbort);
      },
      resolveInitial: resolve,
      rejectInitial: reject,
      unsubscribe,
    };

    ctx.activeWatches.add(watch);
    if (ctx.ready && ctx.transport) {
      sendWatchSub(ctx, watch);
    } else {
      ctx.ensureConnected();
    }
  });
}
