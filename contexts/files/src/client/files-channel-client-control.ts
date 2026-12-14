import { encodeFilesFrame, FILES_MAX_OPEN_WATCHED_FILES } from "../contract.ts";
import { FilesClientError, PRIORITY_RANK } from "./files-channel-client-types.ts";
import type {
  ActiveWatch,
  FilesClientErrorCode,
  FilesChannelClientContext,
  FilesChannelState,
  QueuedOp,
} from "./files-channel-client-types.ts";

// Connection-independent channel state, control frames, and watch bookkeeping (ADR-0038, SIGO-420).

export function sendVisibility(ctx: FilesChannelClientContext): void {
  if (!ctx.ready || !ctx.transport || ctx.disposed) return;
  try {
    ctx.transport.send(encodeFilesFrame({ id: 0, op: "visibility", visible: ctx.visible }));
  } catch {
    // Transport closed before visibility update; state will replay after reconnect.
  }
}

export function sendOpenFiles(ctx: FilesChannelClientContext, root: string): void {
  if (!ctx.ready || !ctx.transport || ctx.disposed) return;
  const counts = ctx.openFileCounts.get(root);
  const paths = counts ? [...counts.keys()].slice(0, FILES_MAX_OPEN_WATCHED_FILES) : [];
  try {
    ctx.transport.send(encodeFilesFrame({ id: 0, op: "open_files", root, paths }));
  } catch {
    // Transport closed before open-files update; state will replay after reconnect.
  }
}

export function syncSessionControlState(ctx: FilesChannelClientContext): void {
  if (!ctx.visible) {
    sendVisibility(ctx);
  }
  for (const [root, counts] of ctx.openFileCounts) {
    if (counts.size > 0) {
      sendOpenFiles(ctx, root);
    }
  }
}

export function setState(ctx: FilesChannelClientContext, next: FilesChannelState): void {
  const state = ctx.store.getState();
  if (state.status === next.status && state.endReason === next.endReason) return;
  ctx.store.setState({
    ...next,
    ...(next.status !== "open" && state.watchingRoots.size > 0 && { watchingRoots: new Set() }),
  });
}

export function syncWatchingRoots(ctx: FilesChannelClientContext): void {
  const roots = new Set<string>();
  for (const watch of ctx.activeWatches) {
    if (watch.op === "watch" && watch.acknowledged) roots.add(watch.root);
  }
  const previous = ctx.store.getState().watchingRoots;
  if (roots.size !== previous.size || [...roots].some((root) => !previous.has(root))) {
    ctx.store.setState({ watchingRoots: roots });
  }
}

export function insertQueued(ctx: FilesChannelClientContext, op: QueuedOp): void {
  const rank = PRIORITY_RANK[op.priority];
  let index = ctx.queue.length;
  for (let i = 0; i < ctx.queue.length; i += 1) {
    const existing = ctx.queue[i];
    if (existing && PRIORITY_RANK[existing.priority] > rank) {
      index = i;
      break;
    }
  }
  ctx.queue.splice(index, 0, op);
}

export function sendWatchSub(ctx: FilesChannelClientContext, watch: ActiveWatch): void {
  if (!ctx.ready || !ctx.transport || ctx.disposed || watch.disposed || watch.sentOnWire) return;
  watch.sentOnWire = true;
  ctx.watchesByWireId.set(watch.wireId, watch);
  try {
    ctx.transport.send(
      encodeFilesFrame({
        id: watch.wireId,
        op: watch.op,
        root: watch.root,
        ...(ctx.resumableWatches && {
          resume: {
            ...(ctx.topicWatches && { topic: true as const }),
            ...(watch.cursor && {
              cursor: ctx.topicWatches
                ? watch.cursor
                : { id: watch.cursor.generation, seq: watch.cursor.seq },
            }),
          },
        }),
      }),
    );
  } catch {
    watch.sentOnWire = false;
    ctx.watchesByWireId.delete(watch.wireId);
  }
}

export function flushWatches(ctx: FilesChannelClientContext): void {
  if (!ctx.ready || !ctx.transport || ctx.disposed) return;
  for (const watch of ctx.activeWatches) {
    if (!watch.disposed && !watch.sentOnWire) {
      sendWatchSub(ctx, watch);
    }
  }
}

export function failWatches(
  ctx: FilesChannelClientContext,
  code: FilesClientErrorCode,
  message: string,
): void {
  for (const watch of Array.from(ctx.activeWatches)) {
    watch.disposed = true;
    watch.cleanupAbort();
    ctx.watchesByWireId.delete(watch.wireId);
    ctx.activeWatches.delete(watch);
    if (!watch.settled && watch.rejectInitial) {
      watch.settled = true;
      const reject = watch.rejectInitial;
      watch.resolveInitial = undefined;
      watch.rejectInitial = undefined;
      reject(new FilesClientError(code, message));
    }
  }
}
