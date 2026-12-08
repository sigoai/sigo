// On-disk format for a measurement run: raw captured frame sequence plus environment metadata.
// Raw data is preserved so reports can be recomputed after threshold tuning without re-measuring.
import { z } from "zod";

const frameSchema = z.object({
  at: z.number().nonnegative(),
  changedPixels: z.number().int().nonnegative(),
});

export const sampleSchema = z.object({
  index: z.number().int().nonnegative(),
  keyDownAt: z.number().nonnegative(),
  frames: z.array(frameSchema),
});

export const runMetaSchema = z.object({
  terminal: z.string().min(1),
  appVersion: z.string(),
  refreshHz: z.number().positive(),
  display: z.string(),
  window: z.object({ width: z.number().positive(), height: z.number().positive() }),
  font: z.string(),
  command: z.string(),
  startedAt: z.string(),
});

export const runFileSchema = z.object({
  meta: runMetaSchema,
  samples: z.array(sampleSchema),
});

export type RunMeta = z.infer<typeof runMetaSchema>;
export type RunFile = z.infer<typeof runFileSchema>;

export function parseRunFile(text: string): RunFile {
  const parsed = runFileSchema.safeParse(JSON.parse(text) as unknown);
  if (!parsed.success) throw new Error(`测量文件格式不对：${parsed.error.message}`);
  return parsed.data;
}
