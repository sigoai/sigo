import { z } from "zod";

import { FILES_TEXT_MAX_BYTES } from "./file-read.ts";
import { validateRelativePath } from "./paths.ts";

// Wire schemas and limits for `file.diff` relative to HEAD (ADR-0038, ADR-0039, SIGO-428).
// Unified diffs are parsed strictly on the server into structured hunks; clients never parse raw patches.

/** Files over 512 KiB do not provide a diff (ADR-0038, Decision 0038, Decision 0081). */
export const FILES_DIFF_MAX_BYTES: number = FILES_TEXT_MAX_BYTES;
/** Hard upper bound on streamed structured hunk JSON payload per `file.diff` response (4 MiB). */
export const FILES_DIFF_MAX_PAYLOAD_BYTES: number = 4 * 1024 * 1024;
/** Maximum structured hunks permitted in one diff response. */
export const FILES_DIFF_MAX_HUNKS: number = 10_000;

export type FilesDiffStatus = "added" | "modified" | "deleted" | "untracked" | "unchanged";

export const filesDiffStatusSchema: z.ZodType<FilesDiffStatus> = z.enum([
  "added",
  "modified",
  "deleted",
  "untracked",
  "unchanged",
]);

export type FilesDiffLineKind = "context" | "add" | "remove";

export const filesDiffLineKindSchema: z.ZodType<FilesDiffLineKind> = z.enum([
  "context",
  "add",
  "remove",
]);

/** Single structured line inside a server-parsed unified diff hunk (structurally identical to `@sigo/code-view` `DiffHunkLine`). */
export interface FilesDiffHunkLine {
  readonly kind: FilesDiffLineKind;
  readonly oldLine: number | null;
  readonly newLine: number | null;
  readonly text: string;
}

const positiveLineSchema: z.ZodType<number> = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
const nonNegativeIntSchema: z.ZodType<number> = z
  .number()
  .int()
  .min(0)
  .max(Number.MAX_SAFE_INTEGER);

export const filesDiffHunkLineSchema: z.ZodType<FilesDiffHunkLine> = z.strictObject({
  kind: filesDiffLineKindSchema,
  oldLine: positiveLineSchema.nullable(),
  newLine: positiveLineSchema.nullable(),
  text: z.string(),
});

/** Structured unified diff hunk parsed on the server (structurally identical to `@sigo/code-view` `DiffHunk`). */
export interface FilesDiffHunk {
  readonly header: string;
  readonly oldStart: number;
  readonly oldLines: number;
  readonly newStart: number;
  readonly newLines: number;
  readonly lines: readonly FilesDiffHunkLine[];
}

export const filesDiffHunkSchema: z.ZodType<FilesDiffHunk> = z.strictObject({
  header: z.string().min(1).max(4096),
  oldStart: nonNegativeIntSchema,
  oldLines: nonNegativeIntSchema,
  newStart: nonNegativeIntSchema,
  newLines: nonNegativeIntSchema,
  lines: z.array(filesDiffHunkLineSchema),
});

export const filesDiffHunksSchema: z.ZodType<readonly FilesDiffHunk[]> = z
  .array(filesDiffHunkSchema)
  .max(FILES_DIFF_MAX_HUNKS);

const diffRelativePathSchema: z.ZodType<string> = z.string().superRefine((value, ctx) => {
  const checked = validateRelativePath(value);
  if (!checked.ok || checked.path === "") {
    ctx.addIssue({
      code: "custom",
      message: checked.ok ? "File path must not be empty." : checked.reason,
    });
  }
});

export interface FilesFileDiffMeta {
  readonly root: string;
  readonly path: string;
  readonly status: FilesDiffStatus;
  readonly added: number;
  readonly removed: number;
  readonly binary: boolean;
  readonly oversized: boolean;
  readonly untracked: boolean;
  readonly sensitive: boolean;
  readonly revision: number;
}

export const filesFileDiffMetaSchema: z.ZodType<FilesFileDiffMeta> = z.strictObject({
  root: z.string().min(1).max(128),
  path: diffRelativePathSchema,
  status: filesDiffStatusSchema,
  added: nonNegativeIntSchema,
  removed: nonNegativeIntSchema,
  binary: z.boolean(),
  oversized: z.boolean(),
  untracked: z.boolean(),
  sensitive: z.boolean(),
  revision: nonNegativeIntSchema,
});

export type FilesFileDiffRequest = {
  readonly id: number;
  readonly op: "file.diff";
  readonly root: string;
  readonly path: string;
};

export type FilesFileDiffMetaResponse = {
  readonly id: number;
  readonly op: "file.diff.meta";
  readonly meta: FilesFileDiffMeta;
  /** True when no `file.diff.chunk` frames follow (binary, oversized, or zero hunks). */
  readonly done: boolean;
};

export type FilesFileDiffChunkResponse = {
  readonly id: number;
  readonly op: "file.diff.chunk";
  readonly seq: number;
  readonly done: boolean;
};
