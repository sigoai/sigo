import {
  FilesChangesUnavailableReason,
  FilesChangeStatus,
  FilesDiffLineKind,
  FilesDiffStatus,
  FilesEntryKind,
  FilesFileKind,
  FilesRootKind,
  FilesTerminalPathTargetKind,
  FilesWatchEventKind,
  isDaemonRpcError,
  StatusCode,
  type FilesAgentWrite as ProtoFilesAgentWrite,
  type FilesChangeEntry as ProtoFilesChangeEntry,
  type FilesChangesSnapshot as ProtoFilesChangesSnapshot,
  type FilesDiffHunk as ProtoFilesDiffHunk,
  type FilesDiffHunkLine as ProtoFilesDiffHunkLine,
  type FilesDirEntry as ProtoFilesDirEntry,
  type FilesFileDiffMeta as ProtoFilesFileDiffMeta,
  type FilesFileReadMeta as ProtoFilesFileReadMeta,
  type FilesRootInfo as ProtoFilesRootInfo,
  type FilesSearchEntry as ProtoFilesSearchEntry,
  type FilesWatchFileChange as ProtoFilesWatchFileChange,
  type WatchEventFrame,
} from "@sigo/daemon-protocol";

import {
  filesErrorCodeSchema,
  type FilesAgentWrite,
  type FilesChangeEntry,
  type FilesChangesSnapshot,
  type FilesChangeStatus as ContractChangeStatus,
  type FilesChangesUnavailableReason as ContractUnavailableReason,
  type FilesDiffHunk,
  type FilesDiffHunkLine,
  type FilesDiffLineKind as ContractDiffLineKind,
  type FilesDiffStatus as ContractDiffStatus,
  type FilesDirEntry,
  type FilesEntryKind as ContractEntryKind,
  type FilesFileDiffMeta,
  type FilesFileGitState,
  type FilesFileKind as ContractFileKind,
  type FilesFileReadMeta,
  type FilesRootInfo,
  type FilesSearchEntry,
  type FilesSearchMatchSpan,
  type FilesTerminalPathTarget,
  type FilesWatchEvent,
  type FilesWatchEventKind as ContractWatchEventKind,
  type FilesWatchFileChange,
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
      return new FilesClientError("disconnected", error.rpcMessage || "Device session revoked.");
    }
    const parsed = filesErrorCodeSchema.safeParse(error.domainCode);
    if (parsed.success) {
      return new FilesClientError(parsed.data, error.rpcMessage || parsed.data);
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
    return new FilesClientError(fallbackCode, error.rpcMessage || fallbackCode);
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

function mapWatchEventKind(kind: FilesWatchEventKind): ContractWatchEventKind {
  if (kind === FilesWatchEventKind.CREATE) return "create";
  if (kind === FilesWatchEventKind.DELETE) return "delete";
  return "update";
}

function mapWatchFileChange(raw: ProtoFilesWatchFileChange): FilesWatchFileChange {
  return {
    path: raw.path,
    kind: mapWatchEventKind(raw.kind),
  };
}

function mapAgentWrite(raw: ProtoFilesAgentWrite): FilesAgentWrite {
  return {
    path: raw.path,
    agentName: raw.hasAgentName && raw.agentName.length > 0 ? raw.agentName : null,
    updatedAt: raw.updatedAt,
    expiresAt: raw.expiresAt,
  };
}

export function mapProtoWatchEvent(raw: WatchEventFrame): FilesWatchEvent {
  return {
    root: raw.root,
    seq: raw.seq,
    dirs: raw.dirs,
    files: raw.files.map(mapWatchFileChange),
    gitMetaChanged: raw.gitMetaChanged,
    changesChanged: raw.changesChanged,
    ...(raw.branchPresent && { branch: raw.hasBranch ? raw.branch : null }),
    ...(raw.overflow && { overflow: true }),
    ...(raw.hasAgentWrites && { agentWrites: raw.agentWrites.map(mapAgentWrite) }),
  };
}

function mapChangeStatus(status: FilesChangeStatus): ContractChangeStatus {
  if (status === FilesChangeStatus.ADDED) return "added";
  if (status === FilesChangeStatus.DELETED) return "deleted";
  return "modified";
}

function mapUnavailableReason(
  reason: FilesChangesUnavailableReason,
): ContractUnavailableReason | undefined {
  if (reason === FilesChangesUnavailableReason.TIMEOUT) return "timeout";
  if (reason === FilesChangesUnavailableReason.FAILED) return "failed";
  return undefined;
}

function mapChangeEntry(raw: ProtoFilesChangeEntry): FilesChangeEntry {
  return {
    path: raw.path,
    status: mapChangeStatus(raw.status),
    ...(raw.untracked && { untracked: true }),
    added: raw.hasAdded ? raw.added : null,
    removed: raw.hasRemoved ? raw.removed : null,
    ...(raw.binary && { binary: true }),
  };
}

export function mapProtoChangesSnapshot(
  raw: ProtoFilesChangesSnapshot | undefined,
): FilesChangesSnapshot {
  if (!raw) {
    throw new FilesClientError("protocol_error", "Missing FilesChangesSnapshot in server event.");
  }
  const reason = mapUnavailableReason(raw.unavailableReason);
  return {
    root: raw.root,
    isGitRepo: raw.isGitRepo,
    entries: raw.entries.map(mapChangeEntry),
    summary: {
      fileCount: raw.summary?.fileCount ?? 0,
      added: raw.summary?.added ?? 0,
      removed: raw.summary?.removed ?? 0,
    },
    ...(raw.truncated && { truncated: true }),
    unavailable: raw.unavailable,
    ...(reason !== undefined && { unavailableReason: reason }),
  };
}

function mapDiffStatus(status: FilesDiffStatus): ContractDiffStatus {
  if (status === FilesDiffStatus.ADDED) return "added";
  if (status === FilesDiffStatus.DELETED) return "deleted";
  if (status === FilesDiffStatus.UNTRACKED) return "untracked";
  if (status === FilesDiffStatus.UNCHANGED) return "unchanged";
  return "modified";
}

function mapDiffLineKind(kind: FilesDiffLineKind): ContractDiffLineKind {
  if (kind === FilesDiffLineKind.ADD) return "add";
  if (kind === FilesDiffLineKind.REMOVE) return "remove";
  return "context";
}

function mapDiffHunkLine(raw: ProtoFilesDiffHunkLine): FilesDiffHunkLine {
  return {
    kind: mapDiffLineKind(raw.kind),
    oldLine: raw.hasOldLine ? raw.oldLine : null,
    newLine: raw.hasNewLine ? raw.newLine : null,
    text: raw.text,
  };
}

export function mapProtoDiffHunk(raw: ProtoFilesDiffHunk): FilesDiffHunk {
  return {
    header: raw.header,
    oldStart: raw.oldStart,
    oldLines: raw.oldLines,
    newStart: raw.newStart,
    newLines: raw.newLines,
    lines: raw.lines.map(mapDiffHunkLine),
  };
}

export function mapProtoFileDiffMeta(raw: ProtoFilesFileDiffMeta | undefined): FilesFileDiffMeta {
  if (!raw) {
    throw new FilesClientError("protocol_error", "Missing FilesFileDiffMeta in server response.");
  }
  return {
    root: raw.root,
    path: raw.path,
    status: mapDiffStatus(raw.status),
    added: raw.added,
    removed: raw.removed,
    binary: raw.binary,
    oversized: raw.oversized,
    untracked: raw.untracked,
    sensitive: raw.sensitive,
    revision: raw.revision,
  };
}

export function mapProtoSearchEntry(raw: ProtoFilesSearchEntry): FilesSearchEntry {
  const matches: readonly FilesSearchMatchSpan[] = raw.matches.map((span) => [
    span.start,
    span.end,
  ]);
  return {
    path: raw.path,
    kind: mapEntryKind(raw.kind),
    ...(matches.length > 0 && { matches }),
  };
}
