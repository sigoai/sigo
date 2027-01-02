import { z } from "zod";

export const PROJECT_DECISIONS_COLLECTION = "project_decisions";
export const ADD_DECISION_MUTATION = "projects.addDecision";

export const UPDATE_DECISION_MUTATION = "projects.updateDecision";
export const TAKE_BACK_DECISION_MUTATION = "projects.takeBackDecision";
export const RESTORE_DECISION_MUTATION = "projects.restoreDecision";

type Identity = { projectId: z.ZodUUID; id: z.ZodUUID };
const identity: Identity = { projectId: z.uuid(), id: z.uuid() };
export const decisionIdentitySchema: z.ZodObject<Identity, z.core.$strict> =
  z.strictObject(identity);
const text: z.ZodString = z
  .string()
  .trim()
  .min(1)
  .max(300)
  .regex(/^[^\p{Cc}\p{Cf}\p{Cs}]+$/u);
export const decisionInputSchema: z.ZodObject<Identity & { text: z.ZodString }, z.core.$strict> =
  z.strictObject({ ...identity, text });
export const projectDecisionSchema: z.ZodObject<
  Identity & {
    text: z.ZodString;
    authorAccountId: z.ZodString;
    createdAt: z.ZodNumber;
    takenBackAt: z.ZodNullable<z.ZodNumber>;
  }
> = z.object({
  ...identity,
  text,
  authorAccountId: z.string().min(1).max(128),
  createdAt: z.number().int().nonnegative(),
  takenBackAt: z.number().int().nonnegative().nullable(),
});
export type ProjectDecision = z.infer<typeof projectDecisionSchema>;
export const decisionResultSchema: z.ZodObject<{ decision: typeof projectDecisionSchema }> =
  z.object({
    decision: projectDecisionSchema,
  });
