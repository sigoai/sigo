import { lstat, open, realpath, stat, type FileHandle } from "node:fs/promises";
import { resolve, sep } from "node:path";

import { fileTypeFromBuffer } from "file-type";
import { isBinaryFile } from "isbinaryfile";

import {
  FILES_CHUNK_BYTES,
  FILES_IMAGE_MAX_BYTES,
  FILES_TEXT_MAX_BYTES,
  FILES_TEXT_MAX_LINES,
  isPreviewableImageMime,
  isSensitiveFilePath,
  validateRelativePath,
  type FilesFileKind,
  type FilesFileReadMeta,
} from "../contract.ts";
import {
  FilesServiceError,
  type ResolvedWorktreeRoot,
  type WorktreeReadFileOptions,
  type WorktreeReadFileResult,
} from "./worktree-source.ts";

// Magic-byte (`file-type`), NUL-byte (`isbinaryfile`), and SVG classification plus bounded local file streaming (ADR-0038, SIGO-421).

const SNIFF_BYTES = 8 * 1024;
/** Hard memory ceiling when collecting the first 2,000 lines of a >512 KiB text file (protects against single-line minified blobs). */
const OVERSIZED_PREVIEW_MAX_BYTES = 2 * 1024 * 1024;
const utf8Lenient = new TextDecoder("utf-8", { fatal: false });

export interface FileClassification {
  readonly kind: FilesFileKind;
  readonly mime: string;
}

function isInsideRoot(rootRealPath: string, candidatePath: string): boolean {
  if (candidatePath === rootRealPath) return true;
  const prefix = rootRealPath.endsWith(sep) ? rootRealPath : `${rootRealPath}${sep}`;
  return candidatePath.startsWith(prefix);
}

function checkAborted(signal: AbortSignal): void {
  if (signal.aborted) {
    throw new FilesServiceError("cancelled", "Operation cancelled.");
  }
}

function mapFsError(error: unknown, fallbackMessage: string): FilesServiceError {
  if (error instanceof FilesServiceError) return error;
  if (error && typeof error === "object" && "code" in error) {
    const code = (error as { code?: unknown }).code;
    if (code === "ENOENT") return new FilesServiceError("not_found", "File not found.");
    if (code === "EISDIR") return new FilesServiceError("not_file", "Path is a directory.");
    if (code === "EACCES" || code === "EPERM") {
      return new FilesServiceError("unavailable", "Permission denied.");
    }
  }
  return new FilesServiceError("internal_error", fallbackMessage);
}

function looksLikeSvg(sample: Uint8Array): boolean {
  let text = utf8Lenient.decode(sample);
  if (text.startsWith("\ufeff")) text = text.slice(1);
  let cursor = text.trimStart();
  // Strip leading XML declarations, DOCTYPEs, and XML comments cleanly.
  let advanced = true;
  while (advanced) {
    advanced = false;
    if (cursor.startsWith("<?")) {
      const end = cursor.indexOf("?>");
      if (end >= 0) {
        cursor = cursor.slice(end + 2).trimStart();
        advanced = true;
      }
    } else if (cursor.startsWith("<!--")) {
      const end = cursor.indexOf("-->");
      if (end >= 0) {
        cursor = cursor.slice(end + 3).trimStart();
        advanced = true;
      }
    } else if (/^<!doctype\b/i.test(cursor)) {
      const end = cursor.indexOf(">");
      if (end >= 0) {
        cursor = cursor.slice(end + 1).trimStart();
        advanced = true;
      }
    }
  }
  if (!/^<svg(?=[\s>/])/i.test(cursor)) return false;
  const lower = cursor.toLowerCase();
  return (
    lower.includes("http://www.w3.org/2000/svg") ||
    lower.includes("viewbox=") ||
    lower.includes("</svg>") ||
    lower.includes("/>")
  );
}

/**
 * Classify a file from its leading bytes and total byte size using magic bytes (`file-type`),
 * NUL/control-byte analysis (`isbinaryfile`), and SVG root-element sniffing — never file extensions alone.
 */
export async function classifyFileBytes(
  sample: Uint8Array,
  totalSize: number,
): Promise<FileClassification> {
  if (totalSize === 0 || sample.byteLength === 0) {
    return { kind: "text", mime: "text/plain" };
  }

  const detected = await fileTypeFromBuffer(sample);
  if (detected) {
    if (isPreviewableImageMime(detected.mime)) {
      return {
        kind: totalSize <= FILES_IMAGE_MAX_BYTES ? "image" : "binary",
        mime: detected.mime,
      };
    }
    if (detected.mime !== "application/xml") {
      return { kind: "binary", mime: detected.mime };
    }
  }

  const sampleBuffer = Buffer.from(sample.buffer, sample.byteOffset, sample.byteLength);
  const binary = await isBinaryFile(sampleBuffer, { size: sample.byteLength });
  if (binary) {
    return { kind: "binary", mime: detected?.mime ?? "application/octet-stream" };
  }

  if (looksLikeSvg(sample)) {
    return {
      kind: totalSize <= FILES_IMAGE_MAX_BYTES ? "image" : "binary",
      mime: "image/svg+xml",
    };
  }

  return {
    kind: "text",
    mime: detected?.mime === "application/xml" ? "application/xml" : "text/plain",
  };
}

/** Count lines in a UTF-8 byte buffer using POSIX line semantics (trailing LF does not add an extra line). */
export function countTextLines(bytes: Uint8Array): number {
  if (bytes.byteLength === 0) return 0;
  let newlines = 0;
  for (let i = 0; i < bytes.byteLength; i += 1) {
    if (bytes[i] === 0x0a) newlines += 1;
  }
  return bytes[bytes.byteLength - 1] === 0x0a ? newlines : newlines + 1;
}

async function* sliceIntoChunks(
  buffer: Uint8Array,
  signal: AbortSignal,
): AsyncIterable<Uint8Array> {
  for (let offset = 0; offset < buffer.byteLength; offset += FILES_CHUNK_BYTES) {
    checkAborted(signal);
    const end = Math.min(offset + FILES_CHUNK_BYTES, buffer.byteLength);
    yield buffer.subarray(offset, end);
  }
}

async function* emptyChunks(): AsyncIterable<Uint8Array> {
  // Intentionally yields zero chunks for binary or 0-byte files.
}

async function readUpTo(fh: FileHandle, limit: number, signal: AbortSignal): Promise<Uint8Array> {
  if (limit <= 0) return new Uint8Array(0);
  const out = Buffer.allocUnsafe(limit);
  let totalRead = 0;
  while (totalRead < limit) {
    checkAborted(signal);
    const toRead = Math.min(FILES_CHUNK_BYTES, limit - totalRead);
    const { bytesRead } = await fh.read(out, totalRead, toRead, totalRead);
    if (bytesRead === 0) break;
    totalRead += bytesRead;
  }
  return out.subarray(0, totalRead);
}

/**
 * Stream an oversized (> 512 KiB) text file to collect the first `maxLines` lines (capped at `OVERSIZED_PREVIEW_MAX_BYTES`)
 * while scanning all remaining bytes for the exact `totalLineCount`.
 */
async function readOversizedTextPreview(
  fh: FileHandle,
  maxLines: number,
  signal: AbortSignal,
): Promise<{
  readonly preview: Uint8Array;
  readonly lineCount: number;
  readonly totalLineCount: number;
}> {
  const readBuf = Buffer.allocUnsafe(FILES_CHUNK_BYTES);
  const collectedParts: Uint8Array[] = [];
  let collectedBytes = 0;
  let collecting = true;
  let previewNewlines = 0;
  let totalNewlines = 0;
  let totalBytes = 0;
  let lastByte = -1;
  let position = 0;

  while (true) {
    checkAborted(signal);
    const { bytesRead } = await fh.read(readBuf, 0, FILES_CHUNK_BYTES, position);
    if (bytesRead === 0) break;
    position += bytesRead;
    totalBytes += bytesRead;
    lastByte = readBuf[bytesRead - 1] ?? -1;

    const wasCollecting = collecting;
    let sliceEnd = bytesRead;
    for (let i = 0; i < bytesRead; i += 1) {
      if (readBuf[i] === 0x0a) {
        totalNewlines += 1;
        if (collecting) {
          previewNewlines += 1;
          if (previewNewlines === maxLines) {
            sliceEnd = i + 1;
            collecting = false;
          }
        }
      }
    }

    if (wasCollecting) {
      const remainingBudget = OVERSIZED_PREVIEW_MAX_BYTES - collectedBytes;
      if (remainingBudget > 0) {
        const take = Math.min(sliceEnd, remainingBudget);
        if (take > 0) {
          const copy = new Uint8Array(take);
          copy.set(readBuf.subarray(0, take));
          collectedParts.push(copy);
          collectedBytes += take;
        }
        if (take < sliceEnd) {
          collecting = false;
        }
      } else {
        collecting = false;
      }
    }
  }

  const preview = new Uint8Array(collectedBytes);
  let offset = 0;
  for (const part of collectedParts) {
    preview.set(part, offset);
    offset += part.byteLength;
  }

  const lineCount = countTextLines(preview);
  const totalLineCount =
    totalBytes === 0 ? 0 : lastByte === 0x0a ? totalNewlines : totalNewlines + 1;
  return { preview, lineCount, totalLineCount };
}

/** Stream chunks directly from an open image file handle (up to `limit` bytes) and close on finish or abort. */
async function* streamFileHandleChunks(
  realTarget: string,
  limit: number,
  signal: AbortSignal,
): AsyncIterable<Uint8Array> {
  const fh = await open(realTarget, "r");
  try {
    let position = 0;
    while (position < limit) {
      checkAborted(signal);
      const toRead = Math.min(FILES_CHUNK_BYTES, limit - position);
      const chunk = Buffer.allocUnsafe(toRead);
      const { bytesRead } = await fh.read(chunk, 0, toRead, position);
      if (bytesRead === 0) break;
      position += bytesRead;
      yield bytesRead === toRead ? chunk : chunk.subarray(0, bytesRead);
    }
  } finally {
    await fh.close().catch(() => undefined);
  }
}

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
