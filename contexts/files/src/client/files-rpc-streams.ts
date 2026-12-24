import { FilesFileReadPurpose, FilesService, type DaemonRpcClient } from "@sigo/daemon-protocol";

import type { FilesDiffHunk, FilesFileDiffMeta, FilesFileReadMeta } from "../contract.ts";
import {
  FilesClientError,
  type FilesFileDiffOptions,
  type FilesFileDiffReply,
  type FilesFileReadOptions,
  type FilesFileReadReply,
} from "./files-client-types.ts";
import {
  concatReadChunks,
  mapProtoDiffHunk,
  mapProtoFileDiffMeta,
  mapProtoFileReadMeta,
  mapProtoRpcError,
} from "./files-codec.ts";

// Streaming reads (`ReadFile`, `ReadDiff`) for `createFilesClient`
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
