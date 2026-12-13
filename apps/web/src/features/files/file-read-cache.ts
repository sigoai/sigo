import {
  filesEnvironmentKey,
  filesReadFilePrefixKey,
  filesReadPreviewQueryKey,
  filesReadQueryKey,
  type FilesChannelClient,
  type FilesFileReadReply,
  type FilesPrefetchTarget,
} from "@sigo/files/client";
import { isSensitiveFilePath, type FilesFileReadMeta } from "@sigo/files/contract";
import type { QueryClient } from "@tanstack/react-query";

// Memory-only TanStack Query integration for `file.read` (ADR-0039, SIGO-421):
// - File contents live ONLY in TanStack Query / React memory and are NEVER written to disk.
// - Sensitive files (`.env*`, `*.pem`, `*.key`, `id_*`, `*.p12`, `.npmrc`, `.netrc`) are NEVER prefetched or cached in QueryClient.
// - Deleted (`gone`) files retain their last read version in memory only and show the deleted notice.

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
