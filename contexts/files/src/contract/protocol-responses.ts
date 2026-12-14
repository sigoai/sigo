import { z } from "zod";

import {
  filesChangesSnapshotSchema,
  type FilesChangesEventResponse,
  type FilesChangesWatchOkResponse,
} from "./changes.ts";
import {
  filesFileDiffMetaSchema,
  type FilesFileDiffChunkResponse,
  type FilesFileDiffMetaResponse,
} from "./file-diff.ts";
import {
  filesFileReadMetaSchema,
  type FilesFileReadChunkResponse,
  type FilesFileReadMetaResponse,
} from "./file-read.ts";
import {
  FILES_DIR_LIST_MAX_CHAIN_DEPTH,
  FILES_DIR_LIST_MAX_ENTRIES,
  type FilesChannelEndReason,
  type FilesErrorCode,
  filesChannelEndReasonSchema,
  filesErrorCodeSchema,
  relativePathSchema,
  requestIdSchema,
  rootHandleSchema,
} from "./protocol-frame.ts";
import { filesWatchStartedSchema } from "./resume.ts";
import {
  FILES_SEARCH_MAX_RESULTS,
  filesSearchEntrySchema,
  type FilesSearchChunkResponse,
} from "./search.ts";
import type { FilesTerminalResolveResponse } from "./terminal-resolve.ts";
import {
  FILES_WATCH_MAX_AGENT_WRITES,
  FILES_WATCH_MAX_DIRS_PER_EVENT,
  FILES_WATCH_MAX_FILES_PER_EVENT,
  filesAgentWriteSchema,
  filesWatchFileChangeSchema,
  type FilesWatchEventResponse,
  type FilesWatchOkResponse,
} from "./watch.ts";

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
