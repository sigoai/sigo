import {
  FilesEntryKind,
  FilesFileKind,
  FilesRootKind,
  FilesTerminalPathTargetKind,
  isDaemonRpcError,
  StatusCode,
  type ProtoFilesDirEntry,
  type ProtoFilesFileReadMeta,
  type ProtoFilesRootInfo,
} from "@sigo/daemon-protocol";

import {
  filesErrorCodeSchema,
  type FilesDirEntry,
  type FilesEntryKind as ContractEntryKind,
  type FilesFileGitState,
  type FilesFileKind as ContractFileKind,
  type FilesFileReadMeta,
  type FilesRootInfo,
  type FilesTerminalPathTarget,
} from "../contract.ts";
import { FilesClientError, type FilesClientErrorCode } from "./files-channel-client-types.ts";

// Pure Protobuf <-> Files contract mappers for `createProtoFilesChannelClient` (SIGO-844).

export function mapProtoRootInfo(raw: ProtoFilesRootInfo | undefined): FilesRootInfo {
  if (!raw) {
    throw new FilesClientError("protocol_error", "Missing FilesRootInfo in server response.");
  }
  return {
    handle: raw.handle,
    name: raw.name,
    kind: raw.kind === FilesRootKind.GIT ? "git" : "directory",
    branch: raw.hasBranch ? raw.branch : null,
    isRemoteMachine: raw.isRemoteMachine,
    revision: raw.revision,
    ...(raw.hasRootPath && raw.rootPath.length > 0 && { rootPath: raw.rootPath }),
  };
}

function mapEntryKind(kind: FilesEntryKind): ContractEntryKind {
  if (kind === FilesEntryKind.DIR) return "dir";
  if (kind === FilesEntryKind.SYMLINK) return "symlink";
  return "file";
}

export function mapProtoDirEntry(raw: ProtoFilesDirEntry): FilesDirEntry {
  return {
    name: raw.name,
    path: raw.path,
    kind: mapEntryKind(raw.kind),
    ...(raw.chain.length >= 2 && { chain: raw.chain }),
    ...(raw.hasSize && { size: raw.size }),
    ...(raw.hasIgnored && raw.ignored && { ignored: true }),
  };
}

function mapFileKind(kind: FilesFileKind): ContractFileKind {
  if (kind === FilesFileKind.IMAGE) return "image";
  if (kind === FilesFileKind.BINARY) return "binary";
  return "text";
}

function mapGitState(raw: string): FilesFileGitState {
  if (raw === "A" || raw === "M" || raw === "D" || raw === "U") return raw;
  return null;
}

export function mapProtoFileReadMeta(raw: ProtoFilesFileReadMeta | undefined): FilesFileReadMeta {
  if (!raw) {
    throw new FilesClientError("protocol_error", "Missing FilesFileReadMeta in server response.");
  }
  return {
    root: raw.root,
    path: raw.path,
    size: raw.size,
    kind: mapFileKind(raw.kind),
    mime: raw.mime,
    lineCount: raw.hasLineCount ? raw.lineCount : null,
    totalLineCount: raw.hasTotalLineCount ? raw.totalLineCount : null,
    truncated: raw.truncated,
    gitState: mapGitState(raw.gitState),
    revision: raw.revision,
    mtimeMs: raw.mtimeMs,
    sensitive: raw.sensitive,
  };
}

export function mapProtoTargetKind(
  kind: FilesTerminalPathTarget["kind"],
): FilesTerminalPathTargetKind {
  if (kind === "file-uri") return FilesTerminalPathTargetKind.FILE_URI;
  if (kind === "relative") return FilesTerminalPathTargetKind.RELATIVE;
  return FilesTerminalPathTargetKind.PATH;
}

export function mapProtoRpcError(error: unknown, signal?: AbortSignal): FilesClientError {
  if (error instanceof FilesClientError) return error;
  if (signal?.aborted) {
    return new FilesClientError("cancelled", "Operation cancelled.");
  }
  if (isDaemonRpcError(error)) {
    if (error.domainCode === "device_revoked" || error.domainCode === "session_required") {
      return new FilesClientError("disconnected", error.message || "Device session revoked.");
    }
    const parsed = filesErrorCodeSchema.safeParse(error.domainCode);
    if (parsed.success) {
      return new FilesClientError(parsed.data, error.message || parsed.data);
    }
    const fallbackCode: FilesClientErrorCode =
      error.status === StatusCode.CANCELLED
        ? "cancelled"
        : error.status === StatusCode.DEADLINE_EXCEEDED
          ? "timeout"
          : error.status === StatusCode.UNAVAILABLE
            ? "unavailable"
            : error.status === StatusCode.INVALID_ARGUMENT
              ? "invalid_request"
              : "internal_error";
    return new FilesClientError(fallbackCode, error.message || fallbackCode);
  }
  if (error instanceof Error && error.name === "AbortError") {
    return new FilesClientError("cancelled", "Operation cancelled.");
  }
  return new FilesClientError(
    "disconnected",
    error instanceof Error ? error.message : "Files channel disconnected.",
  );
}

export function concatReadChunks(chunks: readonly Uint8Array[], totalBytes: number): Uint8Array {
  if (chunks.length === 0 || totalBytes === 0) return new Uint8Array(0);
  if (chunks.length === 1) return chunks[0]!;
  const out = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}
