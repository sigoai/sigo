// Shared verdict and quiet-machine metadata schemas for the Sigo NSH Desktop performance gates.
import { z } from "zod";

export const verdictSchema = z.enum(["pass", "fail", "warn", "skipped"]);
export type Verdict = z.infer<typeof verdictSchema>;

export const quietRuleModeSchema = z.enum(["strict", "flood-aware"]);
export type QuietRuleMode = z.infer<typeof quietRuleModeSchema>;

export const cpuBreakdownSchema = z.object({
  appMean: z.number(),
  daemonMean: z.number(),
  coreMean: z.number(),
  ptyChildrenMean: z.number(),
  windowServerMean: z.number(),
  externalMean: z.number(),
});
export type CpuBreakdown = z.infer<typeof cpuBreakdownSchema>;

export const quietMetadataSchema = z.object({
  loadBefore: z.number(),
  loadDuringMean: z.number(),
  loadDuringMax: z.number(),
  loadAfter: z.number(),
  sampleCount: z.number().int().nonnegative(),
  externalCpuMean: z.number(),
  externalCpuMax: z.number(),
  ownCpuMean: z.number(),
  ownCpuMax: z.number(),
  cpuBreakdown: cpuBreakdownSchema.optional(),
  ruleMode: quietRuleModeSchema,
  valid: z.boolean(),
  violations: z.array(z.string()),
});
export type QuietMetadata = z.infer<typeof quietMetadataSchema>;
