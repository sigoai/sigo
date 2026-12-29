import { z } from "zod";

export const WORKSPACE_RECOVERY_HEADER = "x-sigo-recovery-generation";
export const WORKSPACE_RECOVERY_QUERY = "recoveryGeneration";
export const recoveryGenerationSchema: z.ZodNumber = z.int().positive();
export const workspaceRecoveryStampSchema: z.ZodObject<{ recoveryGeneration: z.ZodNumber }> =
  z.object({ recoveryGeneration: recoveryGenerationSchema });
export interface WorkspaceRecoveryStatus {
  readonly version: 1;
  readonly phase: "open" | "freezing" | "frozen" | "smoke";
  readonly recoveryGeneration: number;
}
export const workspaceRecoveryStatusSchema: z.ZodType<WorkspaceRecoveryStatus> =
  workspaceRecoveryStampSchema.extend({
    version: z.literal(1),
    phase: z.enum(["open", "freezing", "frozen", "smoke"]),
  });
export function workspaceRecoveryPath(workspaceId: string): string {
  return "/v1/workspaces/" + encodeURIComponent(workspaceId) + "/recovery";
}
