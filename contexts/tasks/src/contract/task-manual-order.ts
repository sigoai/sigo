import { generateSortKeyBetween } from "@sigo/workspaces/contract";
import { z } from "zod";

import { taskIdSchema, type TaskRow } from "./tasks.ts";

export const MANUAL_ORDER_TASKS_MUTATION = "tasks.manualOrder";
const manualOrderKeySchema: z.ZodString = z
  .string()
  .min(1)
  .max(1024)
  .regex(/^[0-9A-Za-z]+$/)
  .refine((key) => !key.endsWith("0"));
const anchorSchema: z.ZodObject<
  { id: typeof taskIdSchema; manualOrderKey: z.ZodString },
  z.core.$strict
> = z.strictObject({
  id: taskIdSchema,
  manualOrderKey: z
    .string()
    .min(1)
    .max(1024)
    .regex(/^[0-9A-Za-z]+$/),
});
export const manualOrderAnchorsSchema: z.ZodObject<
  { before: z.ZodOptional<typeof anchorSchema>; after: z.ZodOptional<typeof anchorSchema> },
  z.core.$strict
> = z.strictObject({
  before: anchorSchema.optional(),
  after: anchorSchema.optional(),
});
export type ManualOrderAnchors = z.infer<typeof manualOrderAnchorsSchema>;
export const manualTaskOrderPositionSchema: z.ZodObject<
  {
    id: typeof taskIdSchema;
    manualOrderKey: typeof manualOrderKeySchema;
    anchors: z.ZodOptional<typeof manualOrderAnchorsSchema>;
  },
  z.core.$strict
> = z.strictObject({
  id: taskIdSchema,
  manualOrderKey: manualOrderKeySchema,
  anchors: manualOrderAnchorsSchema.optional(),
});
const manualOrderMoveSchema: z.ZodObject<
  { positions: z.ZodArray<typeof manualTaskOrderPositionSchema> },
  z.core.$strict
> = z.strictObject({ positions: z.array(manualTaskOrderPositionSchema).min(1).max(500) });
const manualOrderUndoSchema: z.ZodObject<{ undoOperationId: z.ZodString }, z.core.$strict> =
  z.strictObject({ undoOperationId: z.string().min(1) });
export const manualTaskOrderInputSchema: z.ZodUnion<
  [typeof manualOrderMoveSchema, typeof manualOrderUndoSchema]
> = z.union([manualOrderMoveSchema, manualOrderUndoSchema]);
export type ManualTaskOrderInput = z.infer<typeof manualTaskOrderInputSchema>;

export type ManualPosition = Pick<TaskRow, "id" | "manualOrderKey">;

/** Removing zero padding preserves the interval and makes every key densely insertable. */
export function generateManualOrderKey(before?: string | null, after?: string | null): string {
  return generateSortKeyBetween(before, after).replace(/0+$/, "");
}

export function compareManualTaskOrder(a: ManualPosition, b: ManualPosition): number {
  if (a.manualOrderKey !== b.manualOrderKey) return a.manualOrderKey < b.manualOrderKey ? -1 : 1;
  return a.id < b.id ? -1 : Number(a.id !== b.id);
}

export function leadingManualTaskKey(tasks: Iterable<ManualPosition>): string {
  let first: string | undefined;
  for (const task of tasks) {
    if (first === undefined || task.manualOrderKey < first) first = task.manualOrderKey;
  }
  return generateManualOrderKey(null, first);
}

export type ManualOrderEdge = "top" | "bottom";

/** Keep the selected Tasks in their shared relative order at the requested group edge. */
export function planManualOrderEdge(
  group: readonly ManualPosition[],
  selectedIds: ReadonlySet<string>,
  edge: ManualOrderEdge,
): ManualPosition[] {
  const ordered = group.toSorted(compareManualTaskOrder);
  const moved = ordered.filter(({ id }) => selectedIds.has(id));
  const rest = ordered.filter(({ id }) => !selectedIds.has(id));
  if (moved.length === 0 || rest.length === 0) return [];
  const currentEdge =
    edge === "top" ? ordered.slice(0, moved.length) : ordered.slice(-moved.length);
  if (currentEdge.every((task, index) => task.id === moved[index]?.id)) return [];
  let before = edge === "bottom" ? rest.at(-1)?.manualOrderKey : undefined;
  const after = edge === "top" ? rest[0]?.manualOrderKey : undefined;
  return moved.map(({ id }) => {
    const manualOrderKey = generateManualOrderKey(before, after);
    before = manualOrderKey;
    return { id, manualOrderKey };
  });
}

/** Spread keys across the available range to keep their lengths bounded. */
export function allocateManualOrderKeys(count: number): string[] {
  const keys: string[] = [];
  function fill(start: number, end: number, before?: string, after?: string) {
    if (start >= end) return;
    const middle = Math.floor((start + end) / 2);
    const key = generateManualOrderKey(before, after);
    keys[middle] = key;
    fill(start, middle, before, key);
    fill(middle + 1, end, key, after);
  }
  fill(0, count);
  return keys;
}
