import type { CoreFileReadResult, CoreMachineTarget } from "@sigo/environment/server";

import {
  FILES_CHUNK_BYTES,
  FILES_IMAGE_MAX_BYTES,
  FILES_TEXT_MAX_BYTES,
  FILES_TEXT_MAX_LINES,
  isSensitiveFilePath,
  validateRelativePath,
  type FilesFileReadMeta,
} from "../contract.ts";
import { classifyFileBytes, countTextLines } from "./file-classification.ts";
import { mapCoreReadFileError } from "./machine-core-errors.ts";
import { checkAborted, isMachineUnavailableError } from "./machine-git-exec.ts";
import { readRemoteBinaryOrImage } from "./machine-remote-binary-read.ts";
import { joinRemotePath, verifyPosixPathInsideRoot } from "./machine-remote-paths.ts";
import {
  FilesServiceError,
  type ResolvedWorktreeRoot,
  type WorktreeReadFileOptions,
  type WorktreeReadFileResult,
} from "./worktree-source.ts";

// Remote file reads via core `file.read` and POSIX `cat` for images (ADR-0038, SIGO-427).

const SNIFF_BYTES = 8 * 1024;
const OVERSIZED_PREVIEW_MAX_BYTES = 2 * 1024 * 1024;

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

function trimToPreviewBudget(bytes: Uint8Array): Uint8Array {
  if (bytes.byteLength <= OVERSIZED_PREVIEW_MAX_BYTES) return bytes;
  return bytes.subarray(0, OVERSIZED_PREVIEW_MAX_BYTES);
}

async function readRemoteTextReply(
  machine: CoreMachineTarget,
  root: ResolvedWorktreeRoot,
  checkedPath: string,
  absPath: string,
  firstRead: CoreFileReadResult,
  options: WorktreeReadFileOptions,
  sensitive: boolean,
): Promise<WorktreeReadFileResult> {
  const { rootHandle, revision, maxBytes, purpose, signal } = options;
  const firstBytes = Buffer.from(firstRead.text, "utf8");

  if (firstRead.lines === 0 && firstBytes.byteLength === 0) {
    const meta: FilesFileReadMeta = {
      root: rootHandle,
      path: checkedPath,
      size: 0,
      kind: "text",
      mime: "text/plain",
      lineCount: 0,
      totalLineCount: 0,
      truncated: false,
      gitState: null,
      revision,
      mtimeMs: 0,
      sensitive,
    };
    return { meta, partial: false, chunks: emptyChunks() };
  }

  const sniff = firstBytes.subarray(0, Math.min(firstBytes.byteLength, SNIFF_BYTES));
  const classified = await classifyFileBytes(sniff, firstBytes.byteLength);
  checkAborted(signal);

  // SVG files are valid UTF-8 text so core `file.read` succeeds; classify them as images (ADR-0038).
  if (classified.kind === "image" && classified.mime === "image/svg+xml") {
    if (root.platform === "windows") {
      throw new FilesServiceError(
        "remote_machine_unsupported",
        "Image preview is not available on Windows remote machines.",
      );
    }
    let svgBytes: Uint8Array = firstBytes;
    if (firstRead.last < firstRead.lines && machine.readFile) {
      const fullSvg = await machine.readFile({ path: absPath }, signal);
      svgBytes = Buffer.from(fullSvg.text, "utf8");
    }
    if (svgBytes.byteLength > FILES_IMAGE_MAX_BYTES) {
      const meta: FilesFileReadMeta = {
        root: rootHandle,
        path: checkedPath,
        size: svgBytes.byteLength,
        kind: "binary",
        mime: "image/svg+xml",
        lineCount: null,
        totalLineCount: null,
        truncated: false,
        gitState: null,
        revision,
        mtimeMs: 0,
        sensitive,
      };
      return { meta, partial: false, chunks: emptyChunks() };
    }
    const limit =
      maxBytes !== undefined ? Math.min(svgBytes.byteLength, maxBytes) : svgBytes.byteLength;
    const partial = maxBytes !== undefined && maxBytes < svgBytes.byteLength;
    const meta: FilesFileReadMeta = {
      root: rootHandle,
      path: checkedPath,
      size: svgBytes.byteLength,
      kind: "image",
      mime: "image/svg+xml",
      lineCount: null,
      totalLineCount: null,
      truncated: false,
      gitState: null,
      revision,
      mtimeMs: 0,
      sensitive,
    };
    return { meta, partial, chunks: sliceIntoChunks(svgBytes.subarray(0, limit), signal) };
  }

  // Case 1: `file.read` returned the entire file within 2,000 lines.
  if (firstRead.last >= firstRead.lines) {
    const totalSize = firstBytes.byteLength;
    if (totalSize <= FILES_TEXT_MAX_BYTES) {
      const limit = maxBytes !== undefined ? Math.min(totalSize, maxBytes) : totalSize;
      const partial = maxBytes !== undefined && maxBytes < totalSize;
      const slice = firstBytes.subarray(0, limit);
      const lines = countTextLines(slice);
      const meta: FilesFileReadMeta = {
        root: rootHandle,
        path: checkedPath,
        size: totalSize,
        kind: "text",
        mime: classified.mime === "application/xml" ? "application/xml" : "text/plain",
        lineCount: lines,
        totalLineCount: partial ? null : firstRead.lines,
        truncated: false,
        gitState: null,
        revision,
        mtimeMs: 0,
        sensitive,
      };
      return { meta, partial, chunks: sliceIntoChunks(slice, signal) };
    }

    const preview =
      purpose === "prefetch" && maxBytes !== undefined
        ? firstBytes.subarray(0, Math.min(totalSize, maxBytes))
        : trimToPreviewBudget(firstBytes);
    const meta: FilesFileReadMeta = {
      root: rootHandle,
      path: checkedPath,
      size: totalSize,
      kind: "text",
      mime: classified.mime === "application/xml" ? "application/xml" : "text/plain",
      lineCount: countTextLines(preview),
      totalLineCount: purpose === "prefetch" && maxBytes !== undefined ? null : firstRead.lines,
      truncated: true,
      gitState: null,
      revision,
      mtimeMs: 0,
      sensitive,
    };
    return {
      meta,
      partial: purpose === "prefetch" && maxBytes !== undefined,
      chunks: sliceIntoChunks(preview, signal),
    };
  }

  // Case 2: file has > 2,000 lines. Prefetch only needs the leading `maxBytes` window.
  if (purpose === "prefetch" && maxBytes !== undefined) {
    const slice = firstBytes.subarray(0, Math.min(firstBytes.byteLength, maxBytes));
    const meta: FilesFileReadMeta = {
      root: rootHandle,
      path: checkedPath,
      size: firstBytes.byteLength,
      kind: "text",
      mime: classified.mime === "application/xml" ? "application/xml" : "text/plain",
      lineCount: countTextLines(slice),
      totalLineCount: null,
      truncated: true,
      gitState: null,
      revision,
      mtimeMs: 0,
      sensitive,
    };
    return { meta, partial: true, chunks: sliceIntoChunks(slice, signal) };
  }

  // If the first 2,000 lines already exceed 512 KiB, return them immediately without a second RPC.
  if (firstBytes.byteLength > FILES_TEXT_MAX_BYTES) {
    const preview = trimToPreviewBudget(firstBytes);
    const meta: FilesFileReadMeta = {
      root: rootHandle,
      path: checkedPath,
      size: firstBytes.byteLength,
      kind: "text",
      mime: classified.mime === "application/xml" ? "application/xml" : "text/plain",
      lineCount: countTextLines(preview),
      totalLineCount: firstRead.lines,
      truncated: true,
      gitState: null,
      revision,
      mtimeMs: 0,
      sensitive,
    };
    return { meta, partial: false, chunks: sliceIntoChunks(preview, signal) };
  }

  // First 2,000 lines fit within 512 KiB: check whether the full file is <= 512 KiB.
  let fullBytes: Uint8Array | undefined;
  if (machine.readFile) {
    try {
      const fullRead = await machine.readFile({ path: absPath }, signal);
      fullBytes = Buffer.from(fullRead.text, "utf8");
    } catch (error) {
      checkAborted(signal);
      if (isMachineUnavailableError(error)) {
        throw new FilesServiceError("unavailable", "Remote machine is disconnected.");
      }
      // File may exceed core's 8 MiB text cap; fall back to the 2,000-line truncated preview below.
      fullBytes = undefined;
    }
  }

  if (fullBytes && fullBytes.byteLength <= FILES_TEXT_MAX_BYTES) {
    const meta: FilesFileReadMeta = {
      root: rootHandle,
      path: checkedPath,
      size: fullBytes.byteLength,
      kind: "text",
      mime: classified.mime === "application/xml" ? "application/xml" : "text/plain",
      lineCount: firstRead.lines,
      totalLineCount: firstRead.lines,
      truncated: false,
      gitState: null,
      revision,
      mtimeMs: 0,
      sensitive,
    };
    return { meta, partial: false, chunks: sliceIntoChunks(fullBytes, signal) };
  }

  const preview = trimToPreviewBudget(firstBytes);
  const meta: FilesFileReadMeta = {
    root: rootHandle,
    path: checkedPath,
    size: fullBytes ? fullBytes.byteLength : firstBytes.byteLength,
    kind: "text",
    mime: classified.mime === "application/xml" ? "application/xml" : "text/plain",
    lineCount: countTextLines(preview),
    totalLineCount: firstRead.lines,
    truncated: true,
    gitState: null,
    revision,
    mtimeMs: 0,
    sensitive,
  };
  return { meta, partial: false, chunks: sliceIntoChunks(preview, signal) };
}

export async function readRemoteFile(
  machine: CoreMachineTarget,
  root: ResolvedWorktreeRoot,
  relativePath: string,
  readOptions: WorktreeReadFileOptions,
  timeoutSeconds: number,
): Promise<WorktreeReadFileResult> {
  const { purpose, signal } = readOptions;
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

  const absPath = joinRemotePath(root.rootPath, checked.path);

  if (root.platform !== "windows") {
    await verifyPosixPathInsideRoot(machine, root.rootPath, absPath, timeoutSeconds, signal);
  }

  let firstRead: CoreFileReadResult | undefined;
  if (!machine.readFile) {
    throw new FilesServiceError("unavailable", "Remote file reading is not available.");
  }
  try {
    firstRead = await machine.readFile(
      { path: absPath, offset: 1, limit: FILES_TEXT_MAX_LINES },
      signal,
    );
  } catch (error) {
    checkAborted(signal);
    const mapped = mapCoreReadFileError(error);
    if (mapped !== "not_text") {
      throw mapped;
    }
  }

  if (firstRead !== undefined) {
    return readRemoteTextReply(
      machine,
      root,
      checked.path,
      absPath,
      firstRead,
      readOptions,
      sensitive,
    );
  }

  return readRemoteBinaryOrImage(
    machine,
    root,
    checked.path,
    absPath,
    timeoutSeconds,
    readOptions,
    sensitive,
  );
}
