import { lstat, open, realpath, stat } from "node:fs/promises";
import { resolve } from "node:path";

import {
  FILES_TEXT_MAX_BYTES,
  FILES_TEXT_MAX_LINES,
  isSensitiveFilePath,
  validateRelativePath,
  type FilesFileReadMeta,
} from "../contract.ts";
import { classifyFileBytes, countTextLines } from "./file-kind.ts";
import {
  checkAborted,
  emptyChunks,
  isInsideRoot,
  mapFsError,
  readOversizedTextPreview,
  readUpTo,
  sliceIntoChunks,
  streamFileHandleChunks,
} from "./file-stream-reader.ts";
import {
  FilesServiceError,
  type ResolvedWorktreeRoot,
  type WorktreeReadFileOptions,
  type WorktreeReadFileResult,
} from "./worktree-source.ts";

const SNIFF_BYTES = 8 * 1024;

export async function readLocalFile(
  root: ResolvedWorktreeRoot,
  relativePath: string,
  options: WorktreeReadFileOptions,
): Promise<WorktreeReadFileResult> {
  const { rootHandle, revision, maxBytes, purpose, signal } = options;
  checkAborted(signal);

  const checked = validateRelativePath(relativePath);
  if (!checked.ok || checked.path === "") {
    throw new FilesServiceError(
      checked.ok ? "not_file" : "invalid_path",
      checked.ok ? "Path is a directory." : checked.reason,
    );
  }

  const sensitive = isSensitiveFilePath(checked.path);
  if (purpose === "prefetch" && sensitive) {
    throw new FilesServiceError(
      "sensitive_prefetch_denied",
      "Sensitive files cannot be prefetched.",
    );
  }

  const candidate = resolve(root.rootPath, checked.path);
  if (!isInsideRoot(root.rootPath, candidate)) {
    throw new FilesServiceError("outside_root", "Target path escapes the Files root.");
  }

  let realTarget: string;
  let info: Awaited<ReturnType<typeof stat>>;
  try {
    await lstat(candidate);
    realTarget = await realpath(candidate);
    if (!isInsideRoot(root.rootPath, realTarget)) {
      throw new FilesServiceError("outside_root", "Target realpath escapes the Files root.");
    }
    info = await stat(realTarget);
  } catch (error) {
    throw mapFsError(error, "Failed to inspect target file.");
  }

  if (info.isDirectory()) {
    throw new FilesServiceError("not_file", "Path is a directory.");
  }
  if (!info.isFile()) {
    throw new FilesServiceError("not_file", "Path is not a regular file.");
  }

  const size = info.size;
  const mtimeMs = info.mtimeMs;

  if (size === 0) {
    const meta: FilesFileReadMeta = {
      root: rootHandle,
      path: checked.path,
      size: 0,
      kind: "text",
      mime: "text/plain",
      lineCount: 0,
      totalLineCount: 0,
      truncated: false,
      gitState: null,
      revision,
      mtimeMs,
      sensitive,
    };
    return { meta, partial: false, chunks: emptyChunks() };
  }

  const fh = await open(realTarget, "r").catch((error: unknown) => {
    throw mapFsError(error, "Failed to open target file.");
  });

  try {
    checkAborted(signal);
    const sniffSize = Math.min(size, SNIFF_BYTES);
    const sniffBuf = Buffer.allocUnsafe(sniffSize);
    const { bytesRead: sniffRead } = await fh.read(sniffBuf, 0, sniffSize, 0);
    const sample = sniffBuf.subarray(0, sniffRead);

    const classified = await classifyFileBytes(sample, size);
    checkAborted(signal);

    // Binary (including images > 8 MiB): metadata only, zero content chunks.
    if (classified.kind === "binary") {
      const meta: FilesFileReadMeta = {
        root: rootHandle,
        path: checked.path,
        size,
        kind: "binary",
        mime: classified.mime,
        lineCount: null,
        totalLineCount: null,
        truncated: false,
        gitState: null,
        revision,
        mtimeMs,
        sensitive,
      };
      return { meta, partial: false, chunks: emptyChunks() };
    }

    // Previewable image (<= 8 MiB): stream raw binary chunks (or first `maxBytes` window for prefetch).
    if (classified.kind === "image") {
      const limit = maxBytes !== undefined ? Math.min(size, maxBytes) : size;
      const partial = maxBytes !== undefined && maxBytes < size;
      const meta: FilesFileReadMeta = {
        root: rootHandle,
        path: checked.path,
        size,
        kind: "image",
        mime: classified.mime,
        lineCount: null,
        totalLineCount: null,
        truncated: false,
        gitState: null,
        revision,
        mtimeMs,
        sensitive,
      };
      return {
        meta,
        partial,
        chunks: streamFileHandleChunks(realTarget, limit, signal),
      };
    }

    // Text <= 512 KiB.
    if (size <= FILES_TEXT_MAX_BYTES) {
      const limit = maxBytes !== undefined ? Math.min(size, maxBytes) : size;
      const partial = maxBytes !== undefined && maxBytes < size;
      const content = await readUpTo(fh, limit, signal);
      const lines = countTextLines(content);
      const meta: FilesFileReadMeta = {
        root: rootHandle,
        path: checked.path,
        size,
        kind: "text",
        mime: classified.mime,
        lineCount: lines,
        totalLineCount: partial ? null : lines,
        truncated: false,
        gitState: null,
        revision,
        mtimeMs,
        sensitive,
      };
      return { meta, partial, chunks: sliceIntoChunks(content, signal) };
    }

    // Oversized text (> 512 KiB): prefetch reads only `maxBytes` window; open returns first 2,000 lines + exact totalLineCount.
    if (purpose === "prefetch" && maxBytes !== undefined) {
      const content = await readUpTo(fh, Math.min(size, maxBytes), signal);
      const meta: FilesFileReadMeta = {
        root: rootHandle,
        path: checked.path,
        size,
        kind: "text",
        mime: classified.mime,
        lineCount: countTextLines(content),
        totalLineCount: null,
        truncated: true,
        gitState: null,
        revision,
        mtimeMs,
        sensitive,
      };
      return { meta, partial: true, chunks: sliceIntoChunks(content, signal) };
    }

    const { preview, lineCount, totalLineCount } = await readOversizedTextPreview(
      fh,
      FILES_TEXT_MAX_LINES,
      signal,
    );
    const meta: FilesFileReadMeta = {
      root: rootHandle,
      path: checked.path,
      size,
      kind: "text",
      mime: classified.mime,
      lineCount,
      totalLineCount,
      truncated: true,
      gitState: null,
      revision,
      mtimeMs,
      sensitive,
    };
    return { meta, partial: false, chunks: sliceIntoChunks(preview, signal) };
  } finally {
    await fh.close().catch(() => undefined);
  }
}
