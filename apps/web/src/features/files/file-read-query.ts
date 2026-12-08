import {
  FilesClientError,
  filesEnvironmentKey,
  filesReadAllKey,
  filesReadFilePrefixKey,
  filesReadPreviewQueryKey,
  filesReadQueryKey,
  filesReadRootPrefixKey,
  type FilesChannelClient,
  type FilesFileReadReply,
  type FilesPrefetchTarget,
} from "@sigo/files/client";
import {
  isSensitiveFilePath,
  type FilesFileReadMeta,
  type FilesOperationPriority,
} from "@sigo/files/contract";
import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";

import { subscribeFilePathChanged } from "./files-watch-bus.ts";

// Memory-only TanStack Query integration for `file.read` (ADR-0039, SIGO-421):
// - File contents live ONLY in TanStack Query / React memory and are NEVER written to disk.
// - Sensitive files (`.env*`, `*.pem`, `*.key`, `id_*`, `*.p12`, `.npmrc`, `.netrc`) are NEVER prefetched or cached in QueryClient.
// - Deleted (`gone`) files retain their last read version in memory only and show the deleted notice.

export {
  filesReadAllKey,
  filesReadFilePrefixKey,
  filesReadPreviewQueryKey,
  filesReadQueryKey,
  filesReadRootPrefixKey,
};

export interface FileReadDocument {
  readonly meta: FilesFileReadMeta;
  readonly text: string | null;
  readonly lines: readonly string[] | null;
  readonly bytes: Uint8Array;
  readonly readAt: number;
  readonly gone: boolean;
  readonly deletedAt?: number | undefined;
}

export type FileReadViewState =
  | {
      readonly status: "loading";
      readonly meta: FilesFileReadMeta | undefined;
      readonly document: undefined;
      readonly error: undefined;
    }
  | {
      readonly status: "ready";
      readonly meta: FilesFileReadMeta;
      readonly document: FileReadDocument;
      readonly error: undefined;
    }
  | {
      readonly status: "gone";
      readonly meta: FilesFileReadMeta;
      readonly document: FileReadDocument;
      readonly error: undefined;
    }
  | {
      readonly status: "error";
      readonly meta: FilesFileReadMeta | undefined;
      readonly document: undefined;
      readonly error: { readonly code: string; readonly message: string };
    };

const utf8Decoder = new TextDecoder("utf-8", { fatal: false });

/** Split UTF-8 text into display lines without adding an empty trailing row for a final newline. */
export function splitFileLines(text: string): readonly string[] {
  if (text.length === 0) return [];
  const normalized = text.replace(/\r\n/g, "\n");
  const trimmed = normalized.endsWith("\n") ? normalized.slice(0, -1) : normalized;
  return trimmed.split("\n");
}

/** Decode a completed `file.read` reply into a memory-only `FileReadDocument`. */
export function decodeFileReadReply(reply: FilesFileReadReply, now = Date.now()): FileReadDocument {
  if (reply.meta.kind === "text") {
    const text = utf8Decoder.decode(reply.bytes);
    return {
      meta: reply.meta,
      text,
      lines: splitFileLines(text),
      bytes: reply.bytes,
      readAt: now,
      gone: false,
    };
  }
  return {
    meta: reply.meta,
    text: null,
    lines: null,
    bytes: reply.bytes,
    readAt: now,
    gone: false,
  };
}

/** Split a root-relative POSIX path into basename and parent directory label. */
export function splitPathNameAndDir(
  path: string,
  rootName: string,
): { readonly name: string; readonly dir: string } {
  const slash = path.lastIndexOf("/");
  if (slash < 0) return { name: path, dir: rootName };
  return { name: path.slice(slash + 1), dir: path.slice(0, slash) };
}

/** Human-readable file size matching FilePeek board formatting (`412 KB`, `2.4 MB`). */
export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return kb >= 100 ? `${Math.round(kb)} KB` : `${Number(kb.toFixed(1))} KB`;
  const mb = kb / 1024;
  return mb >= 100 ? `${Math.round(mb)} MB` : `${Number(mb.toFixed(1))} MB`;
}

const LANGUAGE_BY_EXT: Readonly<Record<string, string>> = {
  ts: "TypeScript",
  mts: "TypeScript",
  cts: "TypeScript",
  tsx: "TypeScript JSX",
  js: "JavaScript",
  mjs: "JavaScript",
  cjs: "JavaScript",
  jsx: "JavaScript JSX",
  md: "Markdown",
  mdx: "MDX",
  json: "JSON",
  jsonc: "JSON",
  css: "CSS",
  html: "HTML",
  xml: "XML",
  yml: "YAML",
  yaml: "YAML",
  toml: "TOML",
  rs: "Rust",
  py: "Python",
  go: "Go",
  sh: "Shell",
  bash: "Shell",
  zsh: "Shell",
  sql: "SQL",
  c: "C",
  h: "C",
  cpp: "C++",
  swift: "Swift",
  kt: "Kotlin",
};

export function detectLanguageLabel(path: string, mime: string): string {
  const slash = path.lastIndexOf("/");
  const base = (slash >= 0 ? path.slice(slash + 1) : path).toLowerCase();
  const dot = base.lastIndexOf(".");
  if (dot > 0) {
    const ext = base.slice(dot + 1);
    const matched = LANGUAGE_BY_EXT[ext];
    if (matched) return matched;
  }
  if (mime === "application/xml") return "XML";
  return "Plain text";
}

export function formatImageFormatLabel(mime: string): string {
  switch (mime) {
    case "image/png":
      return "PNG";
    case "image/jpeg":
      return "JPEG";
    case "image/gif":
      return "GIF";
    case "image/webp":
      return "WebP";
    case "image/svg+xml":
      return "SVG";
    default:
      return "Image";
  }
}

export function formatRelativeAge(timestampMs: number, nowMs = Date.now()): string {
  const diffSec = Math.max(0, Math.floor((nowMs - timestampMs) / 1000));
  if (diffSec < 45) return "Just now";
  const diffMin = Math.round(diffSec / 60);
  if (diffMin < 60) return `${diffMin} min ago`;
  const diffHr = Math.round(diffMin / 60);
  if (diffHr < 24) return `${diffHr} hr ago`;
  const diffDay = Math.round(diffHr / 24);
  return `${diffDay} d ago`;
}

const LAST_READ_LIMIT = 100;

function lastReadKey(environmentKey: string, rootHandle: string, path: string) {
  return filesEnvironmentKey(environmentKey, "last-read", rootHandle, path);
}

/** Retain the last ordinary read through revision changes and deletions, within the Environment scope. */
export function recordLastReadFile(
  queryClient: QueryClient,
  environmentKey: string,
  rootHandle: string,
  path: string,
  doc: FileReadDocument,
): void {
  if (doc.meta.sensitive || isSensitiveFilePath(path)) return;
  queryClient.setQueryData(lastReadKey(environmentKey, rootHandle, path), doc);
  const retained = queryClient.getQueryCache().findAll({
    predicate: ({ queryKey }) =>
      queryKey[0] === "environment" && queryKey[2] === "files" && queryKey[3] === "last-read",
  });
  if (retained.length <= LAST_READ_LIMIT) return;
  retained.sort((left, right) => left.state.dataUpdatedAt - right.state.dataUpdatedAt);
  for (const entry of retained.slice(0, retained.length - LAST_READ_LIMIT)) {
    queryClient.removeQueries({ queryKey: entry.queryKey, exact: true });
  }
}

export function getLastReadFile(
  queryClient: QueryClient,
  environmentKey: string,
  rootHandle: string,
  path: string,
): FileReadDocument | undefined {
  return queryClient.getQueryData<FileReadDocument>(lastReadKey(environmentKey, rootHandle, path));
}

/**
 * Transition an already-read file in memory to `gone` (used by SIGO-423 watch deletion events or refetch `not_found`).
 * Keeps the last read version in memory only without touching disk.
 */
export function markFileGoneInCache(
  queryClient: QueryClient,
  environmentKey: string,
  rootHandle: string,
  path: string,
  deletedAt = Date.now(),
): FileReadDocument | undefined {
  const previous = getLastReadFile(queryClient, environmentKey, rootHandle, path);
  if (!previous) return undefined;
  const goneDoc: FileReadDocument = {
    ...previous,
    gone: true,
    deletedAt,
  };
  recordLastReadFile(queryClient, environmentKey, rootHandle, path, goneDoc);
  queryClient.setQueriesData<FileReadDocument>(
    { queryKey: filesReadFilePrefixKey(environmentKey, rootHandle, path) },
    (existing) => (existing ? { ...existing, gone: true, deletedAt } : goneDoc),
  );
  return goneDoc;
}

/**
 * Prefetch the first metadata frame + first 64 KiB content window at `prefetch` priority.
 * Never prefetches or caches sensitive files. Populates memory cache when the full file fits in the window,
 * or stores the metadata preview for instant Peek shell rendering when larger.
 */
export async function prefetchFilePreview(
  queryClient: QueryClient,
  client: FilesChannelClient,
  target: FilesPrefetchTarget,
  windowBytes: number,
  signal: AbortSignal,
): Promise<void> {
  if (isSensitiveFilePath(target.path)) return;
  const key = filesReadQueryKey(
    target.environmentKey,
    target.rootHandle,
    target.path,
    target.revision,
  );
  if (queryClient.getQueryData<FileReadDocument>(key)) return;

  const reply = await client.readFile(target.rootHandle, target.path, {
    priority: "prefetch",
    purpose: "prefetch",
    maxBytes: windowBytes,
    signal,
  });
  if (signal.aborted || reply.meta.sensitive) return;

  if (!reply.partial) {
    const doc = decodeFileReadReply(reply);
    queryClient.setQueryData(key, doc);
    recordLastReadFile(queryClient, target.environmentKey, target.rootHandle, target.path, doc);
  } else {
    queryClient.setQueryData(
      filesReadPreviewQueryKey(
        target.environmentKey,
        target.rootHandle,
        target.path,
        target.revision,
      ),
      reply.meta,
    );
  }
}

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
