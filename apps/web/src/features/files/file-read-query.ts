import {
  FilesClientError,
  filesEnvironmentKey,
  filesReadPreviewQueryKey,
  filesReadQueryKey,
  type FilesChannelClient,
} from "@sigo/files/client";
import {
  isSensitiveFilePath,
  type FilesFileReadMeta,
  type FilesOperationPriority,
} from "@sigo/files/contract";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";

import {
  decodeFileReadReply,
  getLastReadFile,
  recordLastReadFile,
  type FileReadDocument,
  type FileReadViewState,
} from "./file-read-cache.ts";
import { subscribeFilePathChanged } from "./files-watch-bus.ts";

export {
  filesReadAllKey,
  filesReadFilePrefixKey,
  filesReadPreviewQueryKey,
  filesReadQueryKey,
  filesReadRootPrefixKey,
} from "@sigo/files/client";
export {
  decodeFileReadReply,
  detectLanguageLabel,
  formatFileSize,
  formatImageFormatLabel,
  formatRelativeAge,
  getLastReadFile,
  markFileGoneInCache,
  prefetchFilePreview,
  recordLastReadFile,
  splitFileLines,
  splitPathNameAndDir,
  type FileReadDocument,
  type FileReadViewState,
} from "./file-read-cache.ts";

export interface UseFileReadOptions {
  readonly enabled: boolean;
  readonly client: FilesChannelClient | undefined;
  readonly environmentKey: string;
  readonly rootHandle: string;
  readonly path: string;
  readonly revision: number;
  readonly priority?: FilesOperationPriority | undefined;
}

interface SensitiveReadState {
  readonly key: string;
  readonly status: "loading" | "ready" | "gone" | "error";
  readonly meta?: FilesFileReadMeta | undefined;
  readonly document?: FileReadDocument | undefined;
  readonly error?: { readonly code: string; readonly message: string } | undefined;
}

/**
 * Read a file for Peek with streaming metadata-first rendering, memory-only TanStack Query caching,
 * deleted-file (`gone`) memory retention, and strict zero-cache isolation for sensitive files.
 */
export function useFileRead(options: UseFileReadOptions): FileReadViewState {
  const {
    enabled,
    client,
    environmentKey,
    rootHandle,
    path,
    revision,
    priority = "peek",
  } = options;
  const queryClient = useQueryClient();
  const sensitive = isSensitiveFilePath(path);
  const requestKey = `${environmentKey}\0${rootHandle}\0${path}\0${revision}`;

  // Streaming first-frame metadata (populated on `file.read.meta` before chunks finish).
  const [streamedMeta, setStreamedMeta] = useState<{
    readonly key: string;
    readonly meta: FilesFileReadMeta;
  } | null>(null);

  // Ephemeral in-component state for sensitive files (NEVER stored in QueryClient cache).
  const [sensitiveState, setSensitiveState] = useState<SensitiveReadState | null>(null);

  useEffect(() => {
    if (!enabled || !client || !sensitive || rootHandle.length === 0 || path.length === 0) return;
    let disposed = false;
    let activeController: AbortController | undefined;

    const markSensitiveGone = (): void => {
      setSensitiveState((prev) => {
        if (
          prev?.document &&
          prev.document.meta.root === rootHandle &&
          prev.document.meta.path === path
        ) {
          const goneDoc: FileReadDocument = {
            ...prev.document,
            gone: true,
            deletedAt: prev.document.deletedAt ?? Date.now(),
          };
          return { key: requestKey, status: "gone", meta: goneDoc.meta, document: goneDoc };
        }
        return {
          key: requestKey,
          status: "error",
          error: { code: "not_found", message: "This file was deleted." },
        };
      });
    };

    const load = (): void => {
      activeController?.abort();
      const controller = new AbortController();
      activeController = controller;

      void client
        .readFile(rootHandle, path, {
          priority,
          purpose: "open",
          signal: controller.signal,
          onMeta: (meta) => {
            if (disposed || controller.signal.aborted) return;
            setSensitiveState((prev) =>
              prev?.key === requestKey
                ? { ...prev, meta }
                : { key: requestKey, status: "loading", meta },
            );
          },
        })
        .then((reply) => {
          if (disposed || controller.signal.aborted) return;
          const doc = decodeFileReadReply(reply);
          setSensitiveState({ key: requestKey, status: "ready", meta: doc.meta, document: doc });
        })
        .catch((error: unknown) => {
          if (disposed || controller.signal.aborted) return;
          if (error instanceof FilesClientError && error.code === "cancelled") return;
          if (error instanceof FilesClientError && error.code === "not_found") {
            markSensitiveGone();
            return;
          }
          const code = error instanceof FilesClientError ? error.code : "unavailable";
          const message =
            error instanceof FilesClientError ? error.message : "Could not read file.";
          setSensitiveState({ key: requestKey, status: "error", error: { code, message } });
        });
    };

    load();
    const unsubscribe = subscribeFilePathChanged(environmentKey, rootHandle, path, (change) => {
      if (disposed) return;
      if (change.kind === "delete") {
        activeController?.abort();
        markSensitiveGone();
      } else {
        load();
      }
    });

    return () => {
      disposed = true;
      unsubscribe();
      activeController?.abort();
    };
  }, [enabled, client, sensitive, environmentKey, rootHandle, path, requestKey, priority]);

  const queryKey = sensitive
    ? filesEnvironmentKey(environmentKey, "ephemeral-read" as const)
    : filesReadQueryKey(environmentKey, rootHandle, path, revision);
  const previewMeta = !sensitive
    ? queryClient.getQueryData<FilesFileReadMeta>(
        filesReadPreviewQueryKey(environmentKey, rootHandle, path, revision),
      )
    : undefined;

  const query = useQuery<FileReadDocument, FilesClientError>({
    queryKey,
    enabled: enabled && Boolean(client) && !sensitive && rootHandle.length > 0 && path.length > 0,
    staleTime: () => (client?.isWatchingRoot?.(rootHandle) ? Infinity : 60_000),
    gcTime: sensitive ? 0 : 5 * 60_000,
    retry: false,
    refetchOnWindowFocus: () => !client?.isWatchingRoot?.(rootHandle),
    refetchOnReconnect: () => !client?.isWatchingRoot?.(rootHandle),
    queryFn: async ({ signal }) => {
      if (!client) {
        throw new FilesClientError("disconnected", "Files channel is not connected.");
      }
      try {
        const reply = await client.readFile(rootHandle, path, {
          priority,
          purpose: "open",
          signal,
          onMeta: (meta) => {
            if (!signal.aborted) {
              setStreamedMeta({ key: requestKey, meta });
            }
          },
        });
        if (reply.meta.sensitive) {
          throw new FilesClientError(
            "sensitive_prefetch_denied",
            "This file requires an uncached read.",
          );
        }
        const doc = decodeFileReadReply(reply);
        recordLastReadFile(queryClient, environmentKey, rootHandle, path, doc);
        return doc;
      } catch (error) {
        if (error instanceof FilesClientError && error.code === "not_found") {
          const previous = getLastReadFile(queryClient, environmentKey, rootHandle, path);
          if (previous) {
            const goneDoc: FileReadDocument = {
              ...previous,
              gone: true,
              deletedAt: previous.deletedAt ?? Date.now(),
            };
            recordLastReadFile(queryClient, environmentKey, rootHandle, path, goneDoc);
            return goneDoc;
          }
        }
        throw error;
      }
    },
  });

  if (sensitive) {
    if (
      !sensitiveState ||
      sensitiveState.key !== requestKey ||
      sensitiveState.status === "loading"
    ) {
      return {
        status: "loading",
        meta: sensitiveState?.key === requestKey ? sensitiveState.meta : undefined,
        document: undefined,
        error: undefined,
      };
    }
    if (sensitiveState.status === "gone" && sensitiveState.document) {
      return {
        status: "gone",
        meta: sensitiveState.document.meta,
        document: sensitiveState.document,
        error: undefined,
      };
    }
    if (sensitiveState.status === "ready" && sensitiveState.document) {
      return {
        status: "ready",
        meta: sensitiveState.document.meta,
        document: sensitiveState.document,
        error: undefined,
      };
    }
    return {
      status: "error",
      meta: sensitiveState.meta,
      document: undefined,
      error: sensitiveState.error ?? { code: "unavailable", message: "Could not read file." },
    };
  }

  if (query.data) {
    return query.data.gone
      ? { status: "gone", meta: query.data.meta, document: query.data, error: undefined }
      : { status: "ready", meta: query.data.meta, document: query.data, error: undefined };
  }

  if (query.isError) {
    const code = query.error instanceof FilesClientError ? query.error.code : "unavailable";
    const message =
      code === "not_found"
        ? "This file was deleted."
        : query.error instanceof FilesClientError
          ? query.error.message
          : "Could not read file.";
    return {
      status: "error",
      meta: streamedMeta?.key === requestKey ? streamedMeta.meta : previewMeta,
      document: undefined,
      error: { code, message },
    };
  }

  return {
    status: "loading",
    meta: streamedMeta?.key === requestKey ? streamedMeta.meta : previewMeta,
    document: undefined,
    error: undefined,
  };
}
