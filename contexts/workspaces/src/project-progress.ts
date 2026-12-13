import { z } from "zod";

export interface ProjectProgress {
  readonly completed: number;
  readonly total: number;
  readonly ratio: number | null;
}

export const projectProgressSchema: z.ZodType<ProjectProgress> = z.strictObject({
  completed: z.number().int().nonnegative(),
  total: z.number().int().nonnegative(),
  ratio: z.number().min(0).max(1).nullable(),
});

/** Counts Tasks by status category. An empty or all-canceled Project has no progress ratio. */
export function calculateProjectProgress(categories: Iterable<string>): ProjectProgress {
  let completed = 0;
  let total = 0;
  for (const category of categories) {
    if (category === "canceled") continue;
    total += 1;
    if (category === "completed") completed += 1;
  }
  return { completed, total, ratio: total === 0 ? null : completed / total };
}
