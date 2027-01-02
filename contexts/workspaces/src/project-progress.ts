import { z } from "zod";

import type { ProjectOutcome } from "./project-outcome-contract.ts";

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

/** A Project with no active outcomes has no progress ratio. */
export function calculateProjectProgress(
  outcomes: Iterable<Pick<ProjectOutcome, "deletedAt" | "metAt">>,
): ProjectProgress {
  let completed = 0;
  let total = 0;
  for (const outcome of outcomes) {
    if (outcome.deletedAt !== null) continue;
    total += 1;
    if (outcome.metAt !== null) completed += 1;
  }
  return { completed, total, ratio: total === 0 ? null : completed / total };
}
