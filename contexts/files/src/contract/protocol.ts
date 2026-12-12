import { terminalReferenceSchema, type TerminalReference } from "@sigo/terminals/contract";
import { z } from "zod";

import {
  filesChangesSnapshotSchema,
  type FilesChangesEventResponse,
  type FilesChangesWatchOkResponse,
  type FilesChangesWatchRequest,
} from "./changes.ts";
import {
  filesFileDiffMetaSchema,
  type FilesFileDiffChunkResponse,
  type FilesFileDiffMetaResponse,
  type FilesFileDiffRequest,
} from "./file-diff.ts";
import {
  FILES_IMAGE_MAX_BYTES,
  filesFileReadMetaSchema,
  filesFileReadPurposeSchema,
  type FilesFileReadChunkResponse,
  type FilesFileReadMetaResponse,
  type FilesFileReadRequest,
} from "./file-read.ts";
import { validateRelativePath } from "./paths.ts";
import {
  FILES_MAX_OPEN_WATCHED_FILES,
  type FilesOpenFilesRequest,
  type FilesVisibilityRequest,
} from "./remote.ts";
import { filesWatchResumeSchema, filesWatchStartedSchema } from "./resume.ts";
import {
  FILES_SEARCH_MAX_QUERY_LENGTH,
  FILES_SEARCH_MAX_RESULTS,
  filesSearchEntrySchema,
  type FilesSearchChunkResponse,
  type FilesSearchRequest,
} from "./search.ts";
import {
  filesTerminalPathTargetSchema,
  filesTerminalResolveModeSchema,
  type FilesTerminalResolveRequest,
  type FilesTerminalResolveResponse,
} from "./terminal-resolve.ts";
import {
  FILES_WATCH_MAX_AGENT_WRITES,
  FILES_WATCH_MAX_DIRS_PER_EVENT,
  FILES_WATCH_MAX_FILES_PER_EVENT,
  filesAgentWriteSchema,
  filesWatchFileChangeSchema,
  type FilesWatchEventResponse,
  type FilesWatchOkResponse,
  type FilesWatchRequest,
} from "./watch.ts";

// Files channel binary frame wire contract (ADR-0038, SIGO-420):
// Frame layout: [uint32 big-endian headerLength][UTF-8 JSON header][optional raw binary payload].
// No base64 encoding; JSON headers are validated with Zod at every trust boundary.

export const FILES_CHANNEL_PATH: string = "/api/files/channel";
export const FILES_CHANNEL_PROTOCOL: string = "sigo.files.v1";
export const FILES_CHANNEL_CONTENT_TYPE: string = "application/vnd.sigo.files";
export const FILES_CHANNEL_VERSION: number = 1;

/** Maximum total frame size on the wire (1 MiB, aligned with Relay stream tunnel default). */
export const MAX_FILES_FRAME_BYTES: number = 1024 * 1024;
/** Maximum JSON header length inside a single frame (64 KiB). */
export const MAX_FILES_HEADER_BYTES: number = 64 * 1024;
/** Streaming payload chunk size (64 KiB, ADR-0038). */
export const FILES_CHUNK_BYTES: number = 64 * 1024;
/** Maximum concurrent in-flight operations per channel (ADR-0038). */
export const FILES_MAX_CONCURRENT_OPS: number = 8;
/** Maximum directory entries returned per `dir.list` response (ADR-0038). */
export const FILES_DIR_LIST_MAX_ENTRIES: number = 5_000;
/** Maximum single-child directory chain depth compacted on the server (ADR-0038). */
export const FILES_DIR_LIST_MAX_CHAIN_DEPTH: number = 10;
/** Server-side deadlines in milliseconds (ADR-0038). */
export const FILES_ROOT_OPEN_DEADLINE_MS: number = 5_000;
export const FILES_DIR_LIST_DEADLINE_MS: number = 5_000;
export const FILES_FILE_READ_DEADLINE_MS: number = 5_000;
export const FILES_DIFF_DEADLINE_MS: number = 10_000;

export type FilesOperationPriority = "pane" | "peek" | "prefetch";

export type FilesChannelEndReason =
  | "protocol_error"
  | "access_revoked"
  | "session_ended"
  | "core_changed"
  | "shutdown"
  | "backlog";

export const filesChannelEndReasonSchema: z.ZodType<FilesChannelEndReason> = z.enum([
  "protocol_error",
  "access_revoked",
  "session_ended",
  "core_changed",
  "shutdown",
  "backlog",
]);

export type FilesErrorCode =
  | "invalid_request"
  | "invalid_path"
  | "outside_root"
  | "root_not_found"
  | "terminal_not_found"
  | "not_found"
  | "not_directory"
  | "not_file"
  | "sensitive_prefetch_denied"
  | "cancelled"
  | "timeout"
  | "remote_machine_unsupported"
  | "unavailable"
  | "limit_exceeded"
  | "internal_error";

export const filesErrorCodeSchema: z.ZodType<FilesErrorCode> = z.enum([
  "invalid_request",
  "invalid_path",
  "outside_root",
  "root_not_found",
  "terminal_not_found",
  "not_found",
  "not_directory",
  "not_file",
  "sensitive_prefetch_denied",
  "cancelled",
  "timeout",
  "remote_machine_unsupported",
  "unavailable",
  "limit_exceeded",
  "internal_error",
]);

export const relativePathSchema: z.ZodType<string> = z.string().superRefine((value, ctx) => {
  const checked = validateRelativePath(value);
  if (!checked.ok) {
    ctx.addIssue({ code: "custom", message: checked.reason });
  }
});

const requestIdSchema = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
const rootHandleSchema = z.string().min(1).max(128);

export interface FilesRootInfo {
  readonly handle: string;
  readonly name: string;
  readonly kind: "git" | "directory";
  readonly branch: string | null;
  readonly isRemoteMachine: boolean;
  readonly revision: number;
  /** Canonical absolute root directory path on the target Environment (for File pane paths, Copy path, and local OS actions). */
  readonly rootPath?: string | undefined;
}

export const filesRootInfoSchema: z.ZodType<FilesRootInfo> = z.strictObject({
  handle: rootHandleSchema,
  name: z.string().min(1).max(512),
  kind: z.enum(["git", "directory"]),
  branch: z.string().max(256).nullable(),
  isRemoteMachine: z.boolean(),
  revision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  rootPath: z.string().min(1).max(4096).optional(),
});

export type FilesEntryKind = "dir" | "file" | "symlink";

export interface FilesDirEntry {
  /** Display label relative to the listed parent (e.g. `"web/src"` when compacted). */
  readonly name: string;
  /** Canonical root-relative POSIX path to this entry (deepest folder when compacted). */
  readonly path: string;
  readonly kind: FilesEntryKind;
  /** Present on compacted single-child directory chains (length 2..10). */
  readonly chain?: readonly string[] | undefined;
  /** File byte size when known. */
  readonly size?: number | undefined;
  /** Whether Git marks this entry ignored via per-directory `git check-ignore`. */
  readonly ignored?: boolean | undefined;
}

export const filesDirEntrySchema: z.ZodType<FilesDirEntry> = z.strictObject({
  name: z.string().min(1).max(4096),
  path: relativePathSchema,
  kind: z.enum(["dir", "file", "symlink"]),
  chain: z.array(z.string().min(1).max(512)).min(2).max(FILES_DIR_LIST_MAX_CHAIN_DEPTH).optional(),
  size: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
  ignored: z.boolean().optional(),
});

// Upstream (client -> Host daemon) request frame headers.
export type FilesRootOpenRequest = {
  readonly id: number;
  readonly op: "root.open";
  readonly reference: TerminalReference;
};

export type FilesRootOpenFileRequest = {
  readonly id: number;
  readonly op: "root.open_file";
  readonly environmentId: string;
  readonly coreId: string;
  readonly path: string;
};

export type FilesRootOpenSpaceRequest = {
  readonly id: number;
  readonly op: "root.open_space";
  readonly environmentId: string;
  readonly coreId: string;
  readonly spaceId: string;
};

export type FilesDirListRequest = {
  readonly id: number;
  readonly op: "dir.list";
  readonly root: string;
  readonly path: string;
};

export type FilesCancelRequest = {
  readonly id: 0;
  readonly op: "cancel";
  readonly targetId: number;
};

const nonEmptyRelativePathSchema: z.ZodType<string> = z
  .string()
  .min(1)
  .superRefine((value, ctx) => {
    const checked = validateRelativePath(value);
    if (!checked.ok || checked.path === "") {
      ctx.addIssue({
        code: "custom",
        message: checked.ok ? "File path must not be empty." : checked.reason,
      });
    }
  });

export type FilesRequestHeader =
  | FilesRootOpenRequest
  | FilesRootOpenFileRequest
  | FilesRootOpenSpaceRequest
  | FilesTerminalResolveRequest
  | FilesDirListRequest
  | FilesFileReadRequest
  | FilesFileDiffRequest
  | FilesSearchRequest
  | FilesWatchRequest
  | FilesChangesWatchRequest
  | FilesVisibilityRequest
  | FilesOpenFilesRequest
  | FilesCancelRequest;

export const filesRequestHeaderSchema: z.ZodType<FilesRequestHeader> = z.discriminatedUnion("op", [
  z.strictObject({
    id: requestIdSchema,
    op: z.literal("root.open"),
    reference: terminalReferenceSchema,
  }),
  z.strictObject({
    id: requestIdSchema,
    op: z.literal("root.open_file"),
    environmentId: z.string().min(1).max(256),
    coreId: z.string().min(1).max(256),
    path: z.string().min(1).max(4096),
  }),
  z.strictObject({
    id: requestIdSchema,
    op: z.literal("root.open_space"),
    environmentId: z.string().min(1).max(256),
    coreId: z.string().min(1).max(256),
    spaceId: z.string().min(1).max(256),
  }),
  z.strictObject({
    id: requestIdSchema,
    op: z.literal("terminal.resolve"),
    reference: terminalReferenceSchema,
    target: filesTerminalPathTargetSchema,
    mode: filesTerminalResolveModeSchema.optional(),
  }),
  z.strictObject({
    id: requestIdSchema,
    op: z.literal("dir.list"),
    root: rootHandleSchema,
    // Keep path as bounded string at frame-decode layer so `FilesReader` replies with a structured `invalid_path` error frame without killing the channel.
    path: z.string().max(4096),
  }),
  z.strictObject({
    id: requestIdSchema,
    op: z.literal("file.read"),
    root: rootHandleSchema,
    // Keep path as bounded string at frame-decode layer so `FilesReader` replies with a structured `invalid_path` error frame without killing the channel.
    path: z.string().max(4096),
    maxBytes: z.number().int().min(1).max(FILES_IMAGE_MAX_BYTES).optional(),
    purpose: filesFileReadPurposeSchema.optional(),
  }),
  z.strictObject({
    id: requestIdSchema,
    op: z.literal("file.diff"),
    root: rootHandleSchema,
    // Keep path as bounded string at frame-decode layer so `FilesReader` replies with a structured `invalid_path` error frame without killing the channel.
    path: z.string().max(4096),
  }),
  z.strictObject({
    id: requestIdSchema,
    op: z.literal("search"),
    root: rootHandleSchema,
    query: z.string().max(FILES_SEARCH_MAX_QUERY_LENGTH),
    limit: z.number().int().min(1).max(FILES_SEARCH_MAX_RESULTS).optional(),
  }),
  z.strictObject({
    id: requestIdSchema,
    op: z.literal("watch"),
    root: rootHandleSchema,
    resume: filesWatchResumeSchema.optional(),
  }),
  z.strictObject({
    id: requestIdSchema,
    op: z.literal("changes.watch"),
    root: rootHandleSchema,
    resume: filesWatchResumeSchema.optional(),
  }),
  z.strictObject({
    id: z.literal(0),
    op: z.literal("visibility"),
    visible: z.boolean(),
  }),
  z.strictObject({
    id: z.literal(0),
    op: z.literal("open_files"),
    root: rootHandleSchema,
    paths: z.array(nonEmptyRelativePathSchema).max(FILES_MAX_OPEN_WATCHED_FILES),
  }),
  z.strictObject({
    id: z.literal(0),
    op: z.literal("cancel"),
    targetId: requestIdSchema,
  }),
]);

// Downstream (Host daemon -> client) response frame headers.
export type FilesHelloResponse = {
  readonly id: 0;
  readonly op: "hello";
  readonly version: number;
  readonly maxFrameBytes: number;
  readonly maxConcurrentOps: number;
};

export type FilesEndResponse = {
  readonly id: 0;
  readonly op: "end";
  readonly reason: FilesChannelEndReason;
};

export type FilesRootOpenResponse = {
  readonly id: number;
  readonly op: "root.open.ok";
  readonly root: FilesRootInfo;
  /** Canonical root-relative POSIX path returned for `root.open_file` (ADR-0039, SIGO-432). */
  readonly relativePath?: string | undefined;
};

export type FilesDirListResponse = {
  readonly id: number;
  readonly op: "dir.list.ok";
  readonly root: string;
  readonly path: string;
  readonly entries: readonly FilesDirEntry[];
  readonly truncated: boolean;
};

export type FilesErrorResponse = {
  readonly id: number;
  readonly op: "error";
  readonly code: FilesErrorCode;
  readonly message: string;
};

export type FilesResponseHeader =
  | FilesHelloResponse
  | FilesEndResponse
  | FilesRootOpenResponse
  | FilesTerminalResolveResponse
  | FilesDirListResponse
  | FilesFileReadMetaResponse
  | FilesFileReadChunkResponse
  | FilesFileDiffMetaResponse
  | FilesFileDiffChunkResponse
  | FilesSearchChunkResponse
  | FilesWatchOkResponse
  | FilesWatchEventResponse
  | FilesChangesWatchOkResponse
  | FilesChangesEventResponse
  | FilesErrorResponse;

export const filesResponseHeaderSchema: z.ZodType<FilesResponseHeader> = z.discriminatedUnion(
  "op",
  [
    z.strictObject({
      id: z.literal(0),
      op: z.literal("hello"),
      version: z.number().int().min(1),
      maxFrameBytes: z.number().int().min(1024),
      maxConcurrentOps: z.number().int().min(1),
    }),
    z.strictObject({
      id: z.literal(0),
      op: z.literal("end"),
      reason: filesChannelEndReasonSchema,
    }),
    z.strictObject({
      id: requestIdSchema,
      op: z.literal("root.open.ok"),
      root: filesRootInfoSchema,
      relativePath: relativePathSchema.optional(),
    }),
    z.strictObject({
      id: requestIdSchema,
      op: z.literal("terminal.resolve.ok"),
      found: z.boolean(),
      root: filesRootInfoSchema.optional(),
      relativePath: relativePathSchema.optional(),
      matchedLiteral: z.boolean().optional(),
    }),
    z.strictObject({
      id: requestIdSchema,
      op: z.literal("dir.list.ok"),
      root: rootHandleSchema,
      path: relativePathSchema,
      entries: z.array(filesDirEntrySchema).max(FILES_DIR_LIST_MAX_ENTRIES),
      truncated: z.boolean(),
    }),
    z.strictObject({
      id: requestIdSchema,
      op: z.literal("file.read.meta"),
      meta: filesFileReadMetaSchema,
      done: z.boolean(),
      partial: z.boolean(),
    }),
    z.strictObject({
      id: requestIdSchema,
      op: z.literal("file.read.chunk"),
      seq: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
      done: z.boolean(),
    }),
    z.strictObject({
      id: requestIdSchema,
      op: z.literal("file.diff.meta"),
      meta: filesFileDiffMetaSchema,
      done: z.boolean(),
    }),
    z.strictObject({
      id: requestIdSchema,
      op: z.literal("file.diff.chunk"),
      seq: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
      done: z.boolean(),
    }),
    z.strictObject({
      id: requestIdSchema,
      op: z.literal("search.chunk"),
      root: rootHandleSchema,
      seq: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
      entries: z.array(filesSearchEntrySchema).max(FILES_SEARCH_MAX_RESULTS),
      ancestors: z.array(relativePathSchema).max(FILES_SEARCH_MAX_RESULTS * 8),
      done: z.boolean(),
      totalMatches: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
      truncated: z.boolean(),
      indexTruncated: z.boolean().optional(),
    }),
    z.strictObject({
      id: requestIdSchema,
      op: z.literal("watch.ok"),
      root: rootHandleSchema,
      resume: filesWatchStartedSchema.optional(),
    }),
    z.strictObject({
      id: requestIdSchema,
      op: z.literal("watch.event"),
      root: rootHandleSchema,
      seq: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
      dirs: z.array(relativePathSchema).max(FILES_WATCH_MAX_DIRS_PER_EVENT),
      files: z.array(filesWatchFileChangeSchema).max(FILES_WATCH_MAX_FILES_PER_EVENT),
      gitMetaChanged: z.boolean(),
      changesChanged: z.boolean(),
      branch: z.string().max(256).nullable().optional(),
      overflow: z.boolean().optional(),
      agentWrites: z.array(filesAgentWriteSchema).max(FILES_WATCH_MAX_AGENT_WRITES).optional(),
    }),
    z.strictObject({
      id: requestIdSchema,
      op: z.literal("changes.watch.ok"),
      root: rootHandleSchema,
      resume: filesWatchStartedSchema.optional(),
    }),
    z.strictObject({
      id: requestIdSchema,
      op: z.literal("changes.event"),
      root: rootHandleSchema,
      seq: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
      snapshot: filesChangesSnapshotSchema,
    }),
    z.strictObject({
      id: requestIdSchema,
      op: z.literal("error"),
      code: filesErrorCodeSchema,
      message: z.string().max(1024),
    }),
  ],
);

export interface DecodedFilesFrame<THeader> {
  readonly header: THeader;
  readonly payload: Uint8Array;
}

export class FilesFrameError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FilesFrameError";
  }
}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder("utf-8", { fatal: true });
const EMPTY_PAYLOAD: Uint8Array = new Uint8Array(0);

/** Encode a validated Files channel header plus an optional raw binary payload into one binary frame. */
export function encodeFilesFrame(
  header: FilesRequestHeader | FilesResponseHeader,
  payload?: Uint8Array,
): Uint8Array<ArrayBuffer> {
  const headerBytes = textEncoder.encode(JSON.stringify(header));
  if (headerBytes.byteLength > MAX_FILES_HEADER_BYTES) {
    throw new FilesFrameError("Files frame header exceeds maximum length.");
  }
  const payloadLength = payload?.byteLength ?? 0;
  const totalLength = 4 + headerBytes.byteLength + payloadLength;
  if (totalLength > MAX_FILES_FRAME_BYTES) {
    throw new FilesFrameError("Files frame exceeds maximum frame size.");
  }
  const buffer = new ArrayBuffer(totalLength);
  const out = new Uint8Array(buffer);
  new DataView(buffer).setUint32(0, headerBytes.byteLength, false);
  out.set(headerBytes, 4);
  if (payload && payloadLength > 0) {
    out.set(payload, 4 + headerBytes.byteLength);
  }
  return out;
}

export function decodeFilesFrame(
  bytes: Uint8Array,
  direction: "up",
): DecodedFilesFrame<FilesRequestHeader>;
export function decodeFilesFrame(
  bytes: Uint8Array,
  direction: "down",
): DecodedFilesFrame<FilesResponseHeader>;
export function decodeFilesFrame(
  bytes: Uint8Array,
  direction: "up" | "down",
): DecodedFilesFrame<FilesRequestHeader | FilesResponseHeader> {
  if (bytes.byteLength < 6 || bytes.byteLength > MAX_FILES_FRAME_BYTES) {
    throw new FilesFrameError("Files frame size is out of bounds.");
  }
  const headerLength = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(
    0,
    false,
  );
  if (
    headerLength < 2 ||
    headerLength > MAX_FILES_HEADER_BYTES ||
    4 + headerLength > bytes.byteLength
  ) {
    throw new FilesFrameError("Files frame header length is invalid.");
  }
  let rawJson: string;
  try {
    rawJson = textDecoder.decode(bytes.subarray(4, 4 + headerLength));
  } catch {
    throw new FilesFrameError("Files frame header is not valid UTF-8.");
  }
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(rawJson);
  } catch {
    throw new FilesFrameError("Files frame header is not valid JSON.");
  }
  const schema = direction === "up" ? filesRequestHeaderSchema : filesResponseHeaderSchema;
  const parsed = schema.safeParse(parsedJson);
  if (!parsed.success) {
    throw new FilesFrameError("Files frame header failed schema validation.");
  }
  const payload =
    4 + headerLength < bytes.byteLength ? bytes.subarray(4 + headerLength) : EMPTY_PAYLOAD;
  return { header: parsed.data, payload };
}
