import { z } from "zod";

import { validateRelativePath } from "./paths.ts";

// Remote machine polling constants and client visibility / open-file wire frames (ADR-0038, SIGO-427).

/** Fixed 2 s polling interval for remote `hc machine` roots while watched and visible (ADR-0038). */
export const FILES_REMOTE_POLL_INTERVAL_MS: number = 2_000;
/** Maximum distinct open files tracked per root per client session for remote polling. */
export const FILES_MAX_OPEN_WATCHED_FILES: number = 32;

const rootHandleSchema = z.string().min(1).max(128);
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

export type FilesVisibilityRequest = {
  readonly id: 0;
  readonly op: "visibility";
  readonly visible: boolean;
};

export type FilesOpenFilesRequest = {
  readonly id: 0;
  readonly op: "open_files";
  readonly root: string;
  readonly paths: readonly string[];
};

export const filesVisibilityRequestSchema: z.ZodType<FilesVisibilityRequest> = z.strictObject({
  id: z.literal(0),
  op: z.literal("visibility"),
  visible: z.boolean(),
});

export const filesOpenFilesRequestSchema: z.ZodType<FilesOpenFilesRequest> = z.strictObject({
  id: z.literal(0),
  op: z.literal("open_files"),
  root: rootHandleSchema,
  paths: z.array(nonEmptyRelativePathSchema).max(FILES_MAX_OPEN_WATCHED_FILES),
});
