import { z } from "zod";

import { validateRelativePath } from "./paths.ts";

// Wire schemas and limits for `file.read` streaming over the Files channel (ADR-0038, ADR-0039, SIGO-421).

/** Text files larger than 512 KiB return the first 2,000 lines plus total line count (ADR-0038). */
export const FILES_TEXT_MAX_BYTES: number = 512 * 1024;
/** Line cap for oversized text files (> 512 KiB). */
export const FILES_TEXT_MAX_LINES: number = 2_000;
/** Maximum previewable image size (8 MiB, ADR-0038). */
export const FILES_IMAGE_MAX_BYTES: number = 8 * 1024 * 1024;
/** Hover delay before initiating a prefetch read on Web/Desktop (ADR-0039). */
export const FILES_PREFETCH_DELAY_MS: number = 120;
/** First content window requested during hover prefetch (64 KiB). */
export const FILES_PREFETCH_WINDOW_BYTES: number = 64 * 1024;

/** Previewable image MIME types (SVG is strictly shown as an image, never inlined). */
export const FILES_PREVIEWABLE_IMAGE_MIMES: readonly string[] = [
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "image/svg+xml",
];

const PREVIEWABLE_IMAGE_MIME_SET: ReadonlySet<string> = new Set(FILES_PREVIEWABLE_IMAGE_MIMES);

export function isPreviewableImageMime(mime: string): boolean {
  return PREVIEWABLE_IMAGE_MIME_SET.has(mime);
}

export type FilesFileKind = "text" | "image" | "binary";
export type FilesFileReadPurpose = "open" | "prefetch";
export type FilesFileGitState = "A" | "M" | "D" | "U" | null;

export const filesFileKindSchema: z.ZodType<FilesFileKind> = z.enum(["text", "image", "binary"]);
export const filesFileReadPurposeSchema: z.ZodType<FilesFileReadPurpose> = z.enum([
  "open",
  "prefetch",
]);
export const filesFileGitStateSchema: z.ZodType<FilesFileGitState> = z
  .enum(["A", "M", "D", "U"])
  .nullable();

const fileRelativePathSchema: z.ZodType<string> = z.string().superRefine((value, ctx) => {
  const checked = validateRelativePath(value);
  if (!checked.ok || checked.path === "") {
    ctx.addIssue({
      code: "custom",
      message: checked.ok ? "File path must not be empty." : checked.reason,
    });
  }
});

export interface FilesFileReadMeta {
  readonly root: string;
  readonly path: string;
  readonly size: number;
  readonly kind: FilesFileKind;
  readonly mime: string;
  readonly lineCount: number | null;
  readonly totalLineCount: number | null;
  readonly truncated: boolean;
  readonly gitState: FilesFileGitState;
  readonly revision: number;
  readonly mtimeMs: number;
  readonly sensitive: boolean;
}

export const filesFileReadMetaSchema: z.ZodType<FilesFileReadMeta> = z.strictObject({
  root: z.string().min(1).max(128),
  path: fileRelativePathSchema,
  size: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  kind: filesFileKindSchema,
  mime: z.string().min(1).max(256),
  lineCount: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).nullable(),
  totalLineCount: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).nullable(),
  truncated: z.boolean(),
  gitState: filesFileGitStateSchema,
  revision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  mtimeMs: z.number().min(0),
  sensitive: z.boolean(),
});

export type FilesFileReadRequest = {
  readonly id: number;
  readonly op: "file.read";
  readonly root: string;
  readonly path: string;
  readonly maxBytes?: number | undefined;
  readonly purpose?: FilesFileReadPurpose | undefined;
};

export type FilesFileReadMetaResponse = {
  readonly id: number;
  readonly op: "file.read.meta";
  readonly meta: FilesFileReadMeta;
  /** True when no `file.read.chunk` frames follow (e.g. binary or 0-byte file). */
  readonly done: boolean;
  /** True when content was capped by the caller's `maxBytes` window (e.g. hover prefetch). */
  readonly partial: boolean;
};

export type FilesFileReadChunkResponse = {
  readonly id: number;
  readonly op: "file.read.chunk";
  readonly seq: number;
  readonly done: boolean;
};
