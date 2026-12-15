import { FilesService } from "@sigo/daemon-protocol";

import type { FilesSearchEntry } from "../contract.ts";
import {
  FilesClientError,
  type FilesSearchChunk,
  type FilesSearchOptions,
  type FilesSearchReply,
} from "./files-channel-client-types.ts";
import { mapProtoRpcError, mapProtoSearchEntry } from "./proto-files-mappers.ts";
import type { ProtoFilesStreamHost } from "./proto-files-streams.ts";

// Streaming `Search` RPC helper for `createProtoFilesChannelClient` (ADR-0038, SIGO-859).

export async function runProtoSearch(
  host: ProtoFilesStreamHost,
  root: string,
  query: string,
  requestOptions?: FilesSearchOptions,
): Promise<FilesSearchReply> {
  if (requestOptions?.signal?.aborted) {
    throw new FilesClientError("cancelled", "Operation cancelled.");
  }
  const { rpc } = await host.ensureRpc();
  const operationId = host.nextOperationId();
  const signal = requestOptions?.signal;
  const unbind = host.bindExplicitCancel(rpc, operationId, signal);

  try {
    const stream = rpc.serverStream(
      FilesService.method.search,
      {
        root,
        query,
        limit: requestOptions?.limit ?? 0,
        hasLimit: requestOptions?.limit !== undefined,
        operationId,
      },
      { priority: "bulk", ...(signal && { signal }) },
    );

    let expectedSeq = 0;
    const entries: FilesSearchEntry[] = [];
    const ancestors: string[] = [];
    const seenAncestors = new Set<string>();
    let totalMatches = 0;
    let truncated = false;
    let indexTruncated = false;
    let receivedAny = false;

    for await (const raw of stream) {
      if (raw.seq !== expectedSeq) {
        throw new FilesClientError("protocol_error", "Out-of-order search chunk.");
      }
      expectedSeq += 1;
      receivedAny = true;

      const chunkEntries = raw.entries.map(mapProtoSearchEntry);
      for (const item of chunkEntries) {
        entries.push(item);
      }
      for (const dir of raw.ancestors) {
        if (!seenAncestors.has(dir)) {
          seenAncestors.add(dir);
          ancestors.push(dir);
        }
      }
      totalMatches = raw.totalMatches;
      truncated = raw.truncated;
      if (raw.indexTruncated) {
        indexTruncated = true;
      }

      const chunk: FilesSearchChunk = {
        root: raw.root,
        seq: raw.seq,
        entries: chunkEntries,
        ancestors: raw.ancestors,
        done: raw.done,
        totalMatches: raw.totalMatches,
        truncated: raw.truncated,
        ...(raw.indexTruncated && { indexTruncated: true }),
      };
      requestOptions?.onChunk?.(chunk);
    }

    if (!receivedAny) {
      throw new FilesClientError("protocol_error", "Search stream ended without results.");
    }

    return {
      root,
      query,
      entries,
      ancestors,
      totalMatches,
      truncated,
      ...(indexTruncated && { indexTruncated: true }),
    };
  } catch (error) {
    host.notifyRevokedIfApplicable(error);
    throw mapProtoRpcError(error, signal);
  } finally {
    unbind();
  }
}
