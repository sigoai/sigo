import { open, type FileHandle } from "node:fs/promises";
import { sep } from "node:path";

import { FILES_CHUNK_BYTES } from "../contract.ts";
import { countTextLines } from "./file-kind.ts";
import { FilesServiceError } from "./worktree-source.ts";

// Bounded local file streaming helpers shared by Files classification and reads (ADR-0038, SIGO-421).

/** Hard memory ceiling when collecting the first 2,000 lines of a >512 KiB text file (protects against single-line minified blobs). */
const OVERSIZED_PREVIEW_MAX_BYTES = 2 * 1024 * 1024;

export function isInsideRoot(rootRealPath: string, candidatePath: string): boolean {
  if (candidatePath === rootRealPath) return true;
  const prefix = rootRealPath.endsWith(sep) ? rootRealPath : `${rootRealPath}${sep}`;
  return candidatePath.startsWith(prefix);
}

export function checkAborted(signal: AbortSignal): void {
  if (signal.aborted) {
    throw new FilesServiceError("cancelled", "Operation cancelled.");
  }
}

export function mapFsError(error: unknown, fallbackMessage: string): FilesServiceError {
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

export async function* sliceIntoChunks(
  buffer: Uint8Array,
  signal: AbortSignal,
): AsyncIterable<Uint8Array> {
  for (let offset = 0; offset < buffer.byteLength; offset += FILES_CHUNK_BYTES) {
    checkAborted(signal);
    const end = Math.min(offset + FILES_CHUNK_BYTES, buffer.byteLength);
    yield buffer.subarray(offset, end);
  }
}

export async function* emptyChunks(): AsyncIterable<Uint8Array> {
  // Intentionally yields zero chunks for binary or 0-byte files.
}

export async function readUpTo(
  fh: FileHandle,
  limit: number,
  signal: AbortSignal,
): Promise<Uint8Array> {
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
export async function readOversizedTextPreview(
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
export async function* streamFileHandleChunks(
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
