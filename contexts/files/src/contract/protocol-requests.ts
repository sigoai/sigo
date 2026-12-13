import { terminalReferenceSchema, type TerminalReference } from "@sigo/terminals/contract";
import { z } from "zod";

import type { FilesChangesWatchRequest } from "./changes.ts";
import type { FilesFileDiffRequest } from "./file-diff.ts";
import {
  FILES_IMAGE_MAX_BYTES,
  filesFileReadPurposeSchema,
  type FilesFileReadRequest,
} from "./file-read.ts";
import { validateRelativePath } from "./paths.ts";
import { requestIdSchema, rootHandleSchema } from "./protocol-frame.ts";
import {
  FILES_MAX_OPEN_WATCHED_FILES,
  type FilesOpenFilesRequest,
  type FilesVisibilityRequest,
} from "./remote.ts";
import { filesWatchResumeSchema } from "./resume.ts";
import {
  FILES_SEARCH_MAX_QUERY_LENGTH,
  FILES_SEARCH_MAX_RESULTS,
  type FilesSearchRequest,
} from "./search.ts";
import {
  filesTerminalPathTargetSchema,
  filesTerminalResolveModeSchema,
  type FilesTerminalResolveRequest,
} from "./terminal-resolve.ts";
import type { FilesWatchRequest } from "./watch.ts";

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
