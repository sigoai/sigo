import { z } from "zod";

export const FILES_RESUME_VERSION = 2;

export interface FilesWatchCursor {
  readonly id: string;
  readonly seq: number;
}

export interface FilesWatchResume {
  readonly cursor?: FilesWatchCursor | undefined;
}

export interface FilesWatchStarted {
  readonly id: string;
  readonly resumed: boolean;
}

const streamId = z.string().min(1).max(64);
const cursorSchema: z.ZodType<FilesWatchCursor> = z.strictObject({
  id: streamId,
  seq: z.number().int().nonnegative(),
});
export const filesWatchResumeSchema: z.ZodType<FilesWatchResume> = z.strictObject({
  cursor: cursorSchema.optional(),
});
export const filesWatchStartedSchema: z.ZodType<FilesWatchStarted> = z.strictObject({
  id: streamId,
  resumed: z.boolean(),
});
