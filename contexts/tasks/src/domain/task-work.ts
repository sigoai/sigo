import { z } from "zod";

export const taskWorkSchema: z.ZodObject<{
  id: z.ZodString;
  environmentId: z.ZodString;
  environmentName: z.ZodString;
  agentName: z.ZodString;
  startedAt: z.ZodNumber;
}> = z.object({
  id: z.string().min(1).max(128),
  environmentId: z.string().min(1).max(128),
  environmentName: z.string().min(1).max(128),
  agentName: z.string().trim().min(1).max(128),
  startedAt: z.number().int().nonnegative(),
});
export type TaskWork = z.infer<typeof taskWorkSchema>;

export const taskWorkOutcomeSchema: z.ZodEnum<{
  completed: "completed";
  abandoned: "abandoned";
  lost: "lost";
  canceled: "canceled";
}> = z.enum(["completed", "abandoned", "lost", "canceled"]);
export type TaskWorkOutcome = z.infer<typeof taskWorkOutcomeSchema>;
