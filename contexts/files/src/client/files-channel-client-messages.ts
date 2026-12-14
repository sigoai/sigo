import {
  decodeFilesFrame,
  FILES_DIFF_MAX_PAYLOAD_BYTES,
  FILES_IMAGE_MAX_BYTES,
  FILES_RESUME_VERSION,
  FILES_TOPIC_VERSION,
  FilesFrameError,
  filesDiffHunksSchema,
} from "../contract.ts";
import type { DecodedFilesFrame, FilesResponseHeader } from "../contract.ts";
import {
  flushWatches,
  setState,
  syncSessionControlState,
  syncWatchingRoots,
} from "./files-channel-client-control.ts";
import { pump } from "./files-channel-client-transport.ts";
import { FilesClientError } from "./files-channel-client-types.ts";
import type { FilesChannelClientContext, FilesSearchChunk } from "./files-channel-client-types.ts";

// Downstream frame handling for the Files channel client (ADR-0038, SIGO-420).

const utf8StrictDecoder = new TextDecoder("utf-8", { fatal: true });

function concatChunks(chunks: readonly Uint8Array[], totalBytes: number): Uint8Array {
  if (totalBytes === 0 || chunks.length === 0) return new Uint8Array(0);
  if (chunks.length === 1 && chunks[0]) return chunks[0];
  const merged = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

export function handleMessage(
  ctx: FilesChannelClientContext,
  seq: number,
  bytes: Uint8Array,
): void {
  if (seq !== ctx.connectionSeq || ctx.disposed) return;
  let decoded: DecodedFilesFrame<FilesResponseHeader>;
  try {
    decoded = decodeFilesFrame(bytes, "down");
  } catch (error) {
    if (error instanceof FilesFrameError) {
      setState(ctx, { status: "closed", endReason: "protocol_error" });
      ctx.transport?.close();
      return;
    }
    throw error;
  }
  const { header, payload } = decoded;

  if (header.op === "hello") {
    ctx.ready = true;
    ctx.resumableWatches = header.version >= FILES_RESUME_VERSION;
    ctx.topicWatches = header.version >= FILES_TOPIC_VERSION;
    ctx.negotiatedMax = Math.max(1, Math.min(ctx.configuredMax, header.maxConcurrentOps));
    ctx.reconnectAttempt = 0;
    setState(ctx, { status: "open", endReason: undefined });
    syncSessionControlState(ctx);
    flushWatches(ctx);
    pump(ctx);
    return;
  }

  if (header.op === "end") {
    setState(ctx, { status: ctx.store.getState().status, endReason: header.reason });
    ctx.options.onEnd?.(header.reason);
    return;
  }

  if (header.op === "watch.ok" || header.op === "changes.watch.ok") {
    const watch = ctx.watchesByWireId.get(header.id);
    if (!watch || watch.disposed || watch.acknowledged) return;
    const generation = header.resume?.generation ?? header.resume?.id;
    const through = header.resume?.resumed ? header.resume.through : undefined;
    if (!generation) delete watch.cursor;
    else if (!header.resume?.resumed) watch.cursor = { generation, seq: 0 };
    if (watch.cursor && through !== undefined && through > watch.cursor.seq)
      watch.catchUpTo = through;
    else delete watch.catchUpTo;
    watch.acknowledged = watch.catchUpTo === undefined;
    syncWatchingRoots(ctx);
    if (watch.settled) {
      if (!header.resume?.resumed) watch.onReconnect?.();
    } else if (watch.resolveInitial) {
      watch.settled = true;
      const resolve = watch.resolveInitial;
      watch.resolveInitial = undefined;
      watch.rejectInitial = undefined;
      resolve(watch.unsubscribe);
    }
    return;
  }

  if (header.op === "watch.event") {
    const watch = ctx.watchesByWireId.get(header.id);
    if (watch && !watch.disposed && watch.onEvent) {
      if (watch.cursor && header.seq <= watch.cursor.seq) return;
      watch.onEvent({
        root: header.root,
        seq: header.seq,
        dirs: header.dirs,
        files: header.files,
        gitMetaChanged: header.gitMetaChanged,
        changesChanged: header.changesChanged,
        ...(header.branch !== undefined ? { branch: header.branch } : {}),
        ...(header.overflow ? { overflow: true } : {}),
        ...(header.agentWrites !== undefined ? { agentWrites: header.agentWrites } : {}),
      });
      if (watch.cursor) watch.cursor = { ...watch.cursor, seq: header.seq };
      if (watch.catchUpTo !== undefined && header.seq >= watch.catchUpTo) {
        delete watch.catchUpTo;
        watch.acknowledged = true;
        syncWatchingRoots(ctx);
      }
    }
    return;
  }

  if (header.op === "changes.event") {
    const watch = ctx.watchesByWireId.get(header.id);
    if (watch && !watch.disposed && watch.onSnapshot) {
      if (watch.cursor && header.seq <= watch.cursor.seq) return;
      watch.onSnapshot(header.snapshot);
      if (watch.cursor) watch.cursor = { ...watch.cursor, seq: header.seq };
      if (watch.catchUpTo !== undefined && header.seq >= watch.catchUpTo) {
        delete watch.catchUpTo;
        watch.acknowledged = true;
        syncWatchingRoots(ctx);
      }
    }
    return;
  }

  if (header.op === "error") {
    const watchForError = ctx.watchesByWireId.get(header.id);
    if (watchForError) {
      ctx.watchesByWireId.delete(header.id);
      ctx.activeWatches.delete(watchForError);
      watchForError.disposed = true;
      watchForError.cleanupAbort();
      syncWatchingRoots(ctx);
      if (!watchForError.settled && watchForError.rejectInitial) {
        watchForError.settled = true;
        const reject = watchForError.rejectInitial;
        watchForError.resolveInitial = undefined;
        watchForError.rejectInitial = undefined;
        reject(new FilesClientError(header.code, header.message));
      }
      return;
    }
  }

  const op = ctx.inFlight.get(header.id);
  if (!op) return;

  if (header.op === "error") {
    ctx.inFlight.delete(header.id);
    op.cleanupAbort();
    op.reject(new FilesClientError(header.code, header.message));
    pump(ctx);
    return;
  }

  if (op.stream) {
    if (header.op === "file.read.meta") {
      if (op.stream.meta) {
        ctx.inFlight.delete(header.id);
        op.cleanupAbort();
        op.reject(
          new FilesClientError("protocol_error", "Duplicate file.read.meta frame received."),
        );
        pump(ctx);
        return;
      }
      op.stream.meta = header.meta;
      op.stream.partial = header.partial;
      op.stream.onMeta?.(header.meta);
      if (header.done) {
        ctx.inFlight.delete(header.id);
        op.cleanupAbort();
        op.stream.resolve({
          meta: header.meta,
          bytes: new Uint8Array(0),
          partial: header.partial,
        });
        pump(ctx);
      }
      return;
    }

    if (header.op === "file.read.chunk") {
      if (!op.stream.meta || header.seq !== op.stream.expectedSeq) {
        ctx.inFlight.delete(header.id);
        op.cleanupAbort();
        op.reject(new FilesClientError("protocol_error", "Out-of-order file.read.chunk frame."));
        pump(ctx);
        return;
      }
      op.stream.expectedSeq += 1;
      if (op.stream.totalBytes + payload.byteLength > FILES_IMAGE_MAX_BYTES) {
        ctx.inFlight.delete(header.id);
        op.cleanupAbort();
        op.reject(
          new FilesClientError("protocol_error", "Streamed file payload exceeded maximum limit."),
        );
        pump(ctx);
        return;
      }
      if (payload.byteLength > 0) {
        const copy = new Uint8Array(payload.byteLength);
        copy.set(payload);
        op.stream.chunks.push(copy);
        op.stream.totalBytes += copy.byteLength;
        op.stream.onChunk?.(copy, header.seq);
      }
      if (header.done) {
        ctx.inFlight.delete(header.id);
        op.cleanupAbort();
        op.stream.resolve({
          meta: op.stream.meta,
          bytes: concatChunks(op.stream.chunks, op.stream.totalBytes),
          partial: op.stream.partial,
        });
        pump(ctx);
      }
      return;
    }

    ctx.inFlight.delete(header.id);
    op.cleanupAbort();
    op.reject(new FilesClientError("protocol_error", "Unexpected response for file.read."));
    pump(ctx);
    return;
  }

  if (op.diffStream) {
    if (header.op === "file.diff.meta") {
      if (op.diffStream.meta) {
        ctx.inFlight.delete(header.id);
        op.cleanupAbort();
        op.reject(
          new FilesClientError("protocol_error", "Duplicate file.diff.meta frame received."),
        );
        pump(ctx);
        return;
      }
      op.diffStream.meta = header.meta;
      op.diffStream.onMeta?.(header.meta);
      if (header.done) {
        ctx.inFlight.delete(header.id);
        op.cleanupAbort();
        op.diffStream.resolve({ meta: header.meta, hunks: [] });
        pump(ctx);
      }
      return;
    }

    if (header.op === "file.diff.chunk") {
      if (!op.diffStream.meta || header.seq !== op.diffStream.expectedSeq) {
        ctx.inFlight.delete(header.id);
        op.cleanupAbort();
        op.reject(new FilesClientError("protocol_error", "Out-of-order file.diff.chunk frame."));
        pump(ctx);
        return;
      }
      op.diffStream.expectedSeq += 1;
      if (op.diffStream.totalBytes + payload.byteLength > FILES_DIFF_MAX_PAYLOAD_BYTES) {
        ctx.inFlight.delete(header.id);
        op.cleanupAbort();
        op.reject(
          new FilesClientError("protocol_error", "Streamed diff payload exceeded maximum limit."),
        );
        pump(ctx);
        return;
      }
      if (payload.byteLength > 0) {
        const copy = new Uint8Array(payload.byteLength);
        copy.set(payload);
        op.diffStream.chunks.push(copy);
        op.diffStream.totalBytes += copy.byteLength;
      }
      if (header.done) {
        ctx.inFlight.delete(header.id);
        op.cleanupAbort();
        try {
          const merged = concatChunks(op.diffStream.chunks, op.diffStream.totalBytes);
          const parsedJson: unknown = JSON.parse(utf8StrictDecoder.decode(merged));
          const validated = filesDiffHunksSchema.safeParse(parsedJson);
          if (!validated.success) {
            op.reject(
              new FilesClientError("protocol_error", "Diff hunks failed schema validation."),
            );
            pump(ctx);
            return;
          }
          op.diffStream.resolve({ meta: op.diffStream.meta, hunks: validated.data });
        } catch {
          op.reject(new FilesClientError("protocol_error", "Diff payload is not valid JSON."));
        }
        pump(ctx);
      }
      return;
    }

    ctx.inFlight.delete(header.id);
    op.cleanupAbort();
    op.reject(new FilesClientError("protocol_error", "Unexpected response for file.diff."));
    pump(ctx);
    return;
  }

  if (op.searchStream) {
    if (header.op !== "search.chunk") {
      ctx.inFlight.delete(header.id);
      op.cleanupAbort();
      op.reject(new FilesClientError("protocol_error", "Unexpected response for search."));
      pump(ctx);
      return;
    }
    if (header.seq !== op.searchStream.expectedSeq) {
      ctx.inFlight.delete(header.id);
      op.cleanupAbort();
      op.reject(new FilesClientError("protocol_error", "Out-of-order search.chunk frame."));
      pump(ctx);
      return;
    }
    op.searchStream.expectedSeq += 1;
    for (const entry of header.entries) {
      op.searchStream.entries.push(entry);
    }
    for (const ancestor of header.ancestors) {
      if (!op.searchStream.seenAncestors.has(ancestor)) {
        op.searchStream.seenAncestors.add(ancestor);
        op.searchStream.ancestors.push(ancestor);
      }
    }
    const chunk: FilesSearchChunk = {
      root: header.root,
      seq: header.seq,
      entries: header.entries,
      ancestors: header.ancestors,
      done: header.done,
      totalMatches: header.totalMatches,
      truncated: header.truncated,
      ...(header.indexTruncated ? { indexTruncated: true } : {}),
    };
    op.searchStream.onChunk?.(chunk);
    if (header.done) {
      ctx.inFlight.delete(header.id);
      op.cleanupAbort();
      op.searchStream.resolve({
        root: header.root,
        query: op.searchStream.query,
        entries: op.searchStream.entries,
        ancestors: op.searchStream.ancestors,
        totalMatches: header.totalMatches,
        truncated: header.truncated,
        ...(header.indexTruncated ? { indexTruncated: true } : {}),
      });
      pump(ctx);
    }
    return;
  }

  ctx.inFlight.delete(header.id);
  op.cleanupAbort();
  op.resolve?.(header);
  pump(ctx);
}
