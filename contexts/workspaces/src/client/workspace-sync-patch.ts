import { z } from "zod";

// Business-agnostic conditional field-group patch primitives for Workspace sync optimistic overlays
// (ADR-0059, ADR-0069). Keeps the sync kernel completely independent of content domain schemas.

export type WorkspacePatchCondition =
  | { readonly field: string; readonly op: "eq"; readonly value: unknown }
  | { readonly field: string; readonly op: "neq"; readonly value: unknown }
  | { readonly field: string; readonly op: "in"; readonly values: readonly unknown[] }
  | { readonly field: string; readonly op: "lt"; readonly value: number };

export const workspacePatchConditionSchema: z.ZodType<WorkspacePatchCondition> =
  z.discriminatedUnion("op", [
    z.object({ field: z.string().min(1), op: z.literal("eq"), value: z.unknown() }),
    z.object({ field: z.string().min(1), op: z.literal("neq"), value: z.unknown() }),
    z.object({ field: z.string().min(1), op: z.literal("in"), values: z.array(z.unknown()) }),
    z.object({ field: z.string().min(1), op: z.literal("lt"), value: z.number() }),
  ]);

/** Returns whether every condition holds against the current row's fields. */
export function matchesPatchConditions(
  row: Record<string, unknown>,
  conditions: readonly WorkspacePatchCondition[],
): boolean {
  for (const condition of conditions) {
    const current = row[condition.field];
    switch (condition.op) {
      case "eq":
        if (!Object.is(current, condition.value)) return false;
        break;
      case "neq":
        if (Object.is(current, condition.value)) return false;
        break;
      case "in":
        if (!condition.values.some((candidate) => Object.is(current, candidate))) return false;
        break;
      case "lt":
        if (typeof current !== "number" || !(current < condition.value)) return false;
        break;
    }
  }
  return true;
}

/** Merges defined patch fields onto a shallow copy of `row`, preserving unrelated fields. */
export function applyFieldPatch(
  row: Record<string, unknown>,
  patch: Record<string, unknown>,
): Record<string, unknown> {
  const next: Record<string, unknown> = { ...row };
  for (const [key, value] of Object.entries(patch)) {
    if (value !== undefined) next[key] = value;
  }
  return next;
}
