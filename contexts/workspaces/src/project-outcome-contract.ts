import { z } from "zod";

export const PROJECT_OUTCOMES_COLLECTION = "project_outcomes";
export const ADD_OUTCOME_MUTATION = "projects.addOutcome";

export const MARK_MET_MUTATION = "projects.markMet";
export const REOPEN_OUTCOME_MUTATION = "projects.reopenOutcome";

export const UPDATE_OUTCOME_MUTATION = "projects.updateOutcome";

export const MOVE_OUTCOME_MUTATION = "projects.moveOutcome";

export const DELETE_OUTCOME_MUTATION = "projects.deleteOutcome";

type Identity = { projectId: z.ZodUUID; id: z.ZodUUID };
const identity: Identity = { projectId: z.uuid(), id: z.uuid() };
export const outcomeIdentitySchema: z.ZodObject<Identity, z.core.$strict> =
  z.strictObject(identity);
const sentence: z.ZodString = z
  .string()
  .trim()
  .min(1)
  .max(300)
  .regex(/^[^\p{Cc}\p{Cf}\p{Cs}]+$/u);
const note: z.ZodOptional<z.ZodNullable<z.ZodString>> = sentence.nullable().optional();
export const updateOutcomeInputSchema: z.ZodObject<
  Identity & { sentence: z.ZodOptional<z.ZodString>; note: typeof note },
  z.core.$strict
> = z
  .strictObject({ ...identity, sentence: sentence.optional(), note })
  .refine((input) => input.sentence !== undefined || input.note !== undefined);
type Position = Identity & {
  beforeId: z.ZodOptional<z.ZodUUID>;
  afterId: z.ZodOptional<z.ZodUUID>;
};
const position: Pick<Position, "beforeId" | "afterId"> = {
  beforeId: z.uuid().optional(),
  afterId: z.uuid().optional(),
};

export const moveOutcomeInputSchema: z.ZodObject<Position, z.core.$strict> = z
  .strictObject({ ...identity, ...position })
  .refine(({ beforeId, afterId }) => beforeId !== undefined || afterId !== undefined);
export type OutcomePosition = z.infer<typeof moveOutcomeInputSchema>;

/** Siblings are ordered, active, and exclude the outcome being placed. */
export function outcomeInterval(
  siblings: readonly ProjectOutcome[],
  { beforeId, afterId }: OutcomePosition,
): { index: number; low: string | undefined; high: string | undefined } | undefined {
  const index = beforeId
    ? siblings.findIndex((row) => row.id === beforeId)
    : afterId
      ? siblings.findIndex((row) => row.id === afterId) + 1
      : siblings.length;
  if (index < 0 || (afterId && siblings[index - 1]?.id !== afterId)) return;
  const low = siblings[index - 1]?.orderKey;
  const high = siblings[index]?.orderKey;
  if (low && high && low >= high) return;
  return { index, low, high };
}

export const addOutcomeInputSchema: z.ZodObject<
  Position & { sentence: z.ZodString },
  z.core.$strict
> = z.strictObject({ ...identity, sentence, ...position });
export const projectOutcomeSchema: z.ZodObject<
  Identity & {
    sentence: z.ZodString;
    note: typeof note;
    orderKey: z.ZodString;
    metBy: z.ZodNullable<z.ZodString>;
    metAt: z.ZodNullable<z.ZodNumber>;
    deletedAt: z.ZodNullable<z.ZodNumber>;
  }
> = z
  .object({
    ...identity,
    sentence,
    note,
    orderKey: z
      .string()
      .min(1)
      .regex(/^[0-9A-Za-z]+$/),
    metBy: z.string().min(1).max(128).nullable(),
    metAt: z.number().int().nonnegative().nullable(),
    deletedAt: z.number().int().nonnegative().nullable(),
  })
  .refine(({ metAt, metBy }) => (metAt === null) === (metBy === null));

export type ProjectOutcome = z.infer<typeof projectOutcomeSchema>;
export const outcomeResultSchema: z.ZodObject<{ outcome: typeof projectOutcomeSchema }> = z.object({
  outcome: projectOutcomeSchema,
});
