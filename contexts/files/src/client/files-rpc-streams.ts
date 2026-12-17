import { FilesFileReadPurpose, FilesService, type DaemonRpcClient } from "@sigo/daemon-protocol";

import type {
  FilesChangesSnapshot,
  FilesDiffHunk,
  FilesFileDiffMeta,
  FilesFileReadMeta,
  FilesWatchEvent,
} from "../contract.ts";
import {
  FilesClientError,
  type FilesFileDiffOptions,
  type FilesFileDiffReply,
  type FilesFileReadOptions,
  type FilesFileReadReply,
  type FilesWatchOptions,
} from "./files-channel-client-types.ts";
import {
  concatReadChunks,
  mapProtoChangesSnapshot,
  mapProtoDiffHunk,
  mapProtoFileDiffMeta,
  mapProtoFileReadMeta,
  mapProtoRpcError,
  mapProtoWatchEvent,
} from "./files-codec.ts";

// Streaming RPC helpers (`ReadFile`, `ReadDiff`, `Watch`, `WatchChanges`) for `createFilesClient`
// (ADR-0038, ADR-0039, ADR-0072, SIGO-844, SIGO-858, SIGO-859).

export interface FilesRpcHost {
  /** The shared RPC client, after sending it the visibility and open files collected before its first use. */
  start(): DaemonRpcClient;
  nextOperationId(): string;
  readonly sessionId: string;
  readonly lifetimeSignal: AbortSignal;
  bindExplicitCancel(operationId: string, signal: AbortSignal | undefined): () => void;
  notifyRevokedIfApplicable(error: unknown): void;
  addWatchingRoot(root: string): () => void;
}

export async function readFile(
  host: FilesRpcHost,
  root: string,
  path: string,
  requestOptions?: FilesFileReadOptions,
): Promise<FilesFileReadReply> {
  if (requestOptions?.signal?.aborted) {
    throw new FilesClientError("cancelled", "Operation cancelled.");
  }
  const rpc = host.start();
  const operationId = host.nextOperationId();
  const signal = requestOptions?.signal;
  const unbind = host.bindExplicitCancel(operationId, signal);

  try {
    const stream = rpc.serverStream(
      FilesService.method.readFile,
      {
        root,
        path,
        maxBytes: requestOptions?.maxBytes ?? 0,
        hasMaxBytes: requestOptions?.maxBytes !== undefined,
        purpose:
          requestOptions?.purpose === "prefetch"
            ? FilesFileReadPurpose.PREFETCH
            : FilesFileReadPurpose.OPEN,
        operationId,
      },
      { priority: "bulk", ...(signal && { signal }) },
    );

    let meta: FilesFileReadMeta | undefined;
    let partial = false;
    let expectedSeq = 0;
    let totalBytes = 0;
    const chunks: Uint8Array[] = [];

    for await (const response of stream) {
      if (response.frame.case === "meta") {
        meta = mapProtoFileReadMeta(response.frame.value.meta);
        partial = response.frame.value.partial;
        requestOptions?.onMeta?.(meta);
      } else if (response.frame.case === "chunk") {
        if (!meta) {
          throw new FilesClientError("protocol_error", "Received chunk before file meta.");
        }
        const chunk = response.frame.value;
        if (chunk.seq !== expectedSeq) {
          throw new FilesClientError("protocol_error", "Out-of-order file read chunk.");
        }
        expectedSeq += 1;
        totalBytes += chunk.data.byteLength;
        chunks.push(chunk.data);
        requestOptions?.onChunk?.(chunk.data, chunk.seq);
      }
    }

    if (!meta) {
      throw new FilesClientError("protocol_error", "File read stream ended without metadata.");
    }
    return {
      meta,
      bytes: concatReadChunks(chunks, totalBytes),
      partial,
    };
  } catch (error) {
    host.notifyRevokedIfApplicable(error);
    throw mapProtoRpcError(error, signal);
  } finally {
    unbind();
  }
}

export async function readDiff(
  host: FilesRpcHost,
  root: string,
  path: string,
  requestOptions?: FilesFileDiffOptions,
): Promise<FilesFileDiffReply> {
  if (requestOptions?.signal?.aborted) {
    throw new FilesClientError("cancelled", "Operation cancelled.");
  }
  const rpc = host.start();
  const operationId = host.nextOperationId();
  const signal = requestOptions?.signal;
  const unbind = host.bindExplicitCancel(operationId, signal);

  try {
    const stream = rpc.serverStream(
      FilesService.method.readDiff,
      { root, path, operationId },
      { priority: "bulk", ...(signal && { signal }) },
    );

    let meta: FilesFileDiffMeta | undefined;
    let expectedSeq = 0;
    const hunks: FilesDiffHunk[] = [];

    for await (const response of stream) {
      if (response.frame.case === "meta") {
        meta = mapProtoFileDiffMeta(response.frame.value.meta);
        requestOptions?.onMeta?.(meta);
      } else if (response.frame.case === "hunks") {
        if (!meta) {
          throw new FilesClientError("protocol_error", "Received diff hunks before metadata.");
        }
        const chunk = response.frame.value;
        if (chunk.seq !== expectedSeq) {
          throw new FilesClientError("protocol_error", "Out-of-order diff hunk chunk.");
        }
        expectedSeq += 1;
        for (const rawHunk of chunk.hunks) {
          hunks.push(mapProtoDiffHunk(rawHunk));
        }
      }
    }

    if (!meta) {
      throw new FilesClientError("protocol_error", "File diff stream ended without metadata.");
    }
    return { meta, hunks };
  } catch (error) {
    host.notifyRevokedIfApplicable(error);
    throw mapProtoRpcError(error, signal);
  } finally {
    unbind();
  }
}

function linkAbortSignals(
  target: AbortController,
  ...sources: readonly (AbortSignal | undefined)[]
): () => void {
  const cleanups: (() => void)[] = [];
  for (const src of sources) {
    if (!src) continue;
    if (src.aborted) {
      target.abort(src.reason);
      break;
    }
    const onAbort = (): void => {
      target.abort(src.reason);
    };
    src.addEventListener("abort", onAbort, { once: true });
    cleanups.push(() => src.removeEventListener("abort", onAbort));
  }
  return () => {
    for (const cleanup of cleanups) cleanup();
  };
}

export async function watchRoot(
  host: FilesRpcHost,
  root: string,
  onEvent: (event: FilesWatchEvent) => void,
  watchOptions?: FilesWatchOptions,
): Promise<() => void> {
  if (watchOptions?.signal?.aborted) {
    throw new FilesClientError("cancelled", "Operation cancelled.");
  }
  const rpc = host.start();
  const operationId = host.nextOperationId();
  const watchAbort = new AbortController();
  const unlinkSignals = linkAbortSignals(watchAbort, watchOptions?.signal, host.lifetimeSignal);
  const unbindCancel = host.bindExplicitCancel(operationId, watchAbort.signal);

  const stream = rpc.serverStream(
    FilesService.method.watch,
    { root, operationId, sessionId: host.sessionId },
    { priority: "bulk", signal: watchAbort.signal },
  );
  const iterator = stream[Symbol.asyncIterator]();

  let releaseWatchingRoot: (() => void) | undefined;
  let cleanedUp = false;
  const cleanup = (): void => {
    if (cleanedUp) return;
    cleanedUp = true;
    releaseWatchingRoot?.();
    releaseWatchingRoot = undefined;
    if (!watchAbort.signal.aborted) {
      watchAbort.abort();
    }
    unlinkSignals();
    unbindCancel();
    void iterator.return?.().catch(() => {
      // Best-effort iterator close after abort.
    });
  };

  try {
    const first = await iterator.next();
    if (first.done) {
      throw new FilesClientError("disconnected", "Watch stream closed before ready.");
    }
    if (first.value.frame.case === "event") {
      releaseWatchingRoot = host.addWatchingRoot(root);
      onEvent(mapProtoWatchEvent(first.value.frame.value));
    } else if (first.value.frame.case === "ready") {
      releaseWatchingRoot = host.addWatchingRoot(root);
    } else {
      throw new FilesClientError("protocol_error", "Unexpected initial WatchResponse frame.");
    }
  } catch (error) {
    cleanup();
    host.notifyRevokedIfApplicable(error);
    throw mapProtoRpcError(error, watchOptions?.signal);
  }

  void (async () => {
    try {
      while (!watchAbort.signal.aborted) {
        const next = await iterator.next();
        if (next.done) break;
        if (next.value.frame.case === "event") {
          onEvent(mapProtoWatchEvent(next.value.frame.value));
        }
      }
    } catch (error) {
      host.notifyRevokedIfApplicable(error);
    } finally {
      cleanup();
    }
  })();

  return cleanup;
}

export async function watchChanges(
  host: FilesRpcHost,
  root: string,
  onSnapshot: (snapshot: FilesChangesSnapshot) => void,
  watchOptions?: FilesWatchOptions,
): Promise<() => void> {
  if (watchOptions?.signal?.aborted) {
    throw new FilesClientError("cancelled", "Operation cancelled.");
  }
  const rpc = host.start();
  const operationId = host.nextOperationId();
  const watchAbort = new AbortController();
  const unlinkSignals = linkAbortSignals(watchAbort, watchOptions?.signal, host.lifetimeSignal);
  const unbindCancel = host.bindExplicitCancel(operationId, watchAbort.signal);

  const stream = rpc.serverStream(
    FilesService.method.watchChanges,
    { root, operationId, sessionId: host.sessionId },
    { priority: "bulk", signal: watchAbort.signal },
  );
  const iterator = stream[Symbol.asyncIterator]();

  let cleanedUp = false;
  const cleanup = (): void => {
    if (cleanedUp) return;
    cleanedUp = true;
    if (!watchAbort.signal.aborted) {
      watchAbort.abort();
    }
    unlinkSignals();
    unbindCancel();
    void iterator.return?.().catch(() => {
      // Best-effort iterator close after abort.
    });
  };

  try {
    const first = await iterator.next();
    if (first.done) {
      throw new FilesClientError("disconnected", "Changes watch stream closed before ready.");
    }
    if (first.value.frame.case === "event") {
      onSnapshot(mapProtoChangesSnapshot(first.value.frame.value.snapshot));
    } else if (first.value.frame.case !== "ready") {
      throw new FilesClientError(
        "protocol_error",
        "Unexpected initial WatchChangesResponse frame.",
      );
    }
  } catch (error) {
    cleanup();
    host.notifyRevokedIfApplicable(error);
    throw mapProtoRpcError(error, watchOptions?.signal);
  }

  void (async () => {
    try {
      while (!watchAbort.signal.aborted) {
        const next = await iterator.next();
        if (next.done) break;
        if (next.value.frame.case === "event") {
          onSnapshot(mapProtoChangesSnapshot(next.value.frame.value.snapshot));
        }
      }
    } catch (error) {
      host.notifyRevokedIfApplicable(error);
    } finally {
      cleanup();
    }
  })();

  return cleanup;
}
