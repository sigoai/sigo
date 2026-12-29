import { z } from "zod";

export const WORKSPACE_RECOVERY_HEADER = "x-sigo-recovery-generation";
export const WORKSPACE_RECOVERY_QUERY = "recoveryGeneration";
export const recoveryGenerationSchema: z.ZodNumber = z.int().positive();
export const workspaceRecoveryStampSchema: z.ZodObject<{ recoveryGeneration: z.ZodNumber }> =
  z.object({ recoveryGeneration: recoveryGenerationSchema });
const instant = z.int().nonnegative().max(8640000000000000);
export interface RecoveryTimeline {
  readonly pointAt: number;
  readonly frozenAt: number;
  readonly updatedAt: number;
}
export const recoveryTimelineSchema: z.ZodType<RecoveryTimeline> = z
  .object({
    pointAt: instant,
    frozenAt: instant,
    updatedAt: instant,
  })
  .refine(({ pointAt, frozenAt, updatedAt }) => pointAt <= frozenAt && frozenAt <= updatedAt);
export interface WorkspaceRecoveryStatus {
  readonly timeline?: RecoveryTimeline | undefined;
  readonly version: 1;
  readonly phase: "open" | "freezing" | "frozen" | "smoke";
  readonly recoveryGeneration: number;
}
export const workspaceRecoveryStatusSchema: z.ZodType<WorkspaceRecoveryStatus> =
  workspaceRecoveryStampSchema.extend({
    timeline: recoveryTimelineSchema.optional(),
    version: z.literal(1),
    phase: z.enum(["open", "freezing", "frozen", "smoke"]),
  });
export function workspaceRecoveryPath(workspaceId: string): string {
  return "/v1/workspaces/" + encodeURIComponent(workspaceId) + "/recovery";
}
