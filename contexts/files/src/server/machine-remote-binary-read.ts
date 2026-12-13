import type { CoreMachineTarget } from "@sigo/environment/server";

import { FILES_IMAGE_MAX_BYTES, type FilesFileReadMeta } from "../contract.ts";
import { classifyFileBytes } from "./file-classification.ts";
import { checkAborted, isMachineUnavailableError } from "./machine-git-exec.ts";
import { emptyChunks, sliceIntoChunks } from "./machine-remote-read.ts";
import {
  FilesServiceError,
  type ResolvedWorktreeRoot,
  type WorktreeReadFileOptions,
  type WorktreeReadFileResult,
} from "./worktree-source.ts";

// Remote binary and image reads via POSIX argv `cat` (ADR-0038, SIGO-427).

const SNIFF_BYTES = 8 * 1024;
const IMAGE_EXTENSION_RE = /\.(?:png|jpe?g|gif|webp|svg)$/i;

export async function readRemoteBinaryOrImage(
  machine: CoreMachineTarget,
  root: ResolvedWorktreeRoot,
  checkedPath: string,
  absPath: string,
  timeoutSeconds: number,
  options: WorktreeReadFileOptions,
  sensitive: boolean,
): Promise<WorktreeReadFileResult> {
  const { rootHandle, revision, maxBytes, signal } = options;

  if (root.platform === "windows") {
    if (IMAGE_EXTENSION_RE.test(checkedPath)) {
      throw new FilesServiceError(
        "remote_machine_unsupported",
        "Image preview is not available on Windows remote machines.",
      );
    }
    const meta: FilesFileReadMeta = {
      root: rootHandle,
      path: checkedPath,
      size: 0,
      kind: "binary",
      mime: "application/octet-stream",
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

  let execResult;
  try {
    // Strictly pass argv `["cat", absPath]` without any shell interpolation (ADR-0038, SIGO-427).
    execResult = await machine.exec(
      { argv: ["cat", absPath], cwd: root.rootPath, timeoutSeconds },
      signal,
    );
  } catch (error) {
    checkAborted(signal);
    if (isMachineUnavailableError(error)) {
      throw new FilesServiceError("unavailable", "Remote machine is disconnected.");
    }
    throw new FilesServiceError("unavailable", "Could not read remote file.");
  }

  checkAborted(signal);
  if (execResult.timedOut) {
    throw new FilesServiceError("timeout", "Remote file read timed out.");
  }
  if (execResult.code !== 0) {
    const stderr = execResult.stderr.toString("utf8");
    if (/no such file|not found|enoent/i.test(stderr)) {
      throw new FilesServiceError("not_found", "File not found.");
    }
    if (/is a directory|eisdir/i.test(stderr)) {
      throw new FilesServiceError("not_file", "Path is a directory.");
    }
    throw new FilesServiceError("unavailable", "Could not read remote file.");
  }

  const rawBytes = execResult.stdout;
  const totalSize = execResult.truncated ? FILES_IMAGE_MAX_BYTES + 1 : rawBytes.byteLength;
  const sniff = rawBytes.subarray(0, Math.min(rawBytes.byteLength, SNIFF_BYTES));
  const classified = await classifyFileBytes(sniff, totalSize);
  checkAborted(signal);

  if (
    classified.kind === "image" &&
    !execResult.truncated &&
    rawBytes.byteLength <= FILES_IMAGE_MAX_BYTES
  ) {
    const limit =
      maxBytes !== undefined ? Math.min(rawBytes.byteLength, maxBytes) : rawBytes.byteLength;
    const partial = maxBytes !== undefined && maxBytes < rawBytes.byteLength;
    const meta: FilesFileReadMeta = {
      root: rootHandle,
      path: checkedPath,
      size: rawBytes.byteLength,
      kind: "image",
      mime: classified.mime,
      lineCount: null,
      totalLineCount: null,
      truncated: false,
      gitState: null,
      revision,
      mtimeMs: 0,
      sensitive,
    };
    return {
      meta,
      partial,
      chunks: sliceIntoChunks(rawBytes.subarray(0, limit), signal),
    };
  }

  const meta: FilesFileReadMeta = {
    root: rootHandle,
    path: checkedPath,
    size: rawBytes.byteLength,
    kind: "binary",
    mime: classified.kind === "text" ? "application/octet-stream" : classified.mime,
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
