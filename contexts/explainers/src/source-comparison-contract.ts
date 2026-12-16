import { z } from "zod";

import {
  explainerCommitSchema,
  explainerSourcePathSchema,
  MAX_EXPLAINER_SOURCE_FILES,
} from "./origin-contract.ts";

export interface ExplainerSourceChange {
  path: string;
  newPath: string | null;
  kind: "modified" | "renamed" | "deleted" | "typeChanged";
  added: number | null;
  removed: number | null;
}

export interface ExplainerSourceComparison {
  baselineCommit: string;
  targetCommit: string;
  branch: string;
  comparedAt: number;
  total: number;
  changes: ExplainerSourceChange[];
}

const sourceFileCount = z.number().int().min(0).max(MAX_EXPLAINER_SOURCE_FILES);
const lineCount = z.number().int().nonnegative().nullable();
const changeSchema: z.ZodType<ExplainerSourceChange, ExplainerSourceChange> = z
  .strictObject({
    path: explainerSourcePathSchema,
    newPath: explainerSourcePathSchema.nullable(),
    kind: z.enum(["modified", "renamed", "deleted", "typeChanged"]),
    added: lineCount,
    removed: lineCount,
  })
  .refine(({ kind, path, newPath, added, removed }) => {
    const rename = kind === "renamed" ? newPath !== null && newPath !== path : newPath === null;
    return rename && (added === null) === (removed === null);
  });

export const explainerSourceComparisonSchema: z.ZodType<
  ExplainerSourceComparison,
  ExplainerSourceComparison
> = z
  .strictObject({
    baselineCommit: explainerCommitSchema,
    targetCommit: explainerCommitSchema,
    branch: z
      .string()
      .min(1)
      .max(1024)
      .refine((name) => !/[\p{Control}\s]/u.test(name)),
    comparedAt: z.number().int().nonnegative(),
    total: sourceFileCount.min(1),
    changes: z.array(changeSchema).max(MAX_EXPLAINER_SOURCE_FILES),
  })
  .refine(
    ({ total, changes }) =>
      changes.length <= total && new Set(changes.map(({ path }) => path)).size === changes.length,
  );

export interface ExplainerSourceComparisonResponse {
  comparison: ExplainerSourceComparison | null;
  checkedAt?: number | null | undefined;
  checkedCommit?: string | null | undefined;
}

export const explainerSourceComparisonResponseSchema: z.ZodType<ExplainerSourceComparisonResponse> =
  z.object({
    comparison: explainerSourceComparisonSchema.nullable(),
    checkedAt: z.number().int().nonnegative().nullable().optional(),
    checkedCommit: explainerCommitSchema.nullable().optional(),
  });

export const sharedSourceComparisonSchema: z.ZodType<{ changed: number | null }> = z.object({
  changed: sourceFileCount.nullable(),
});
