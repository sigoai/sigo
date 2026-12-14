import { z } from "zod";

export const FILES_RESUME_VERSION = 2;
export const FILES_TOPIC_VERSION = 3;

export interface FilesWatchCursor {
  readonly generation: string;
  readonly seq: number;
}

interface LegacyWatchCursor {
  readonly id: string;
  readonly seq: number;
}

export interface FilesWatchResume {
  readonly topic?: true | undefined;
  readonly cursor?: FilesWatchCursor | LegacyWatchCursor | undefined;
}

export interface FilesWatchStarted {
  readonly id?: string | undefined;
  readonly generation?: string | undefined;
  readonly through?: number | undefined;
  readonly resumed: boolean;
}

const streamId = z.string().min(1).max(64);
const sequence = z.number().int().nonnegative();
const cursorSchema = z.union([
  z.strictObject({ generation: streamId, seq: sequence }),
  z.strictObject({ id: streamId, seq: sequence }),
]);
export const filesWatchResumeSchema: z.ZodType<FilesWatchResume> = z.strictObject({
  topic: z.literal(true).optional(),
  cursor: cursorSchema.optional(),
});
export const filesWatchStartedSchema: z.ZodType<FilesWatchStarted> = z.union([
  z.strictObject({ id: streamId, resumed: z.boolean() }),
  z.strictObject({ generation: streamId, through: sequence, resumed: z.boolean() }),
]);
