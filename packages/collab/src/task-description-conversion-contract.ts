import { z } from "zod";

const blockIdSchema = z.string().min(1).max(128);

export interface DescriptionConversionEntry {
  readonly blockId: string;
  readonly itemId?: string | undefined;
  readonly itemType?: "taskItem" | "listItem" | undefined;
  readonly itemChecked?: boolean | undefined;
  readonly from: number;
  readonly to: number;
  readonly expected: string;
  readonly startAnchor?: string | undefined;
  readonly endAnchor?: string | undefined;
}

export interface DescriptionConversionSource {
  readonly taskId: string;
  readonly entries: readonly DescriptionConversionEntry[];
}

export const descriptionConversionEntrySchema: z.ZodType<DescriptionConversionEntry> = z
  .strictObject({
    blockId: blockIdSchema,
    itemId: blockIdSchema.optional(),
    itemType: z.enum(["taskItem", "listItem"]).optional(),
    itemChecked: z.boolean().optional(),
    from: z.number().int().nonnegative().max(524_288),
    to: z.number().int().positive().max(524_288),
    expected: z.string().min(1).max(524_288),
    startAnchor: z.string().min(1).max(256).optional(),
    endAnchor: z.string().min(1).max(256).optional(),
  })
  .refine(
    ({ from, to, startAnchor, endAnchor }) =>
      from < to && Boolean(startAnchor) === Boolean(endAnchor),
  );

export const descriptionConversionSourceSchema: z.ZodType<DescriptionConversionSource> = z
  .strictObject({
    taskId: z.string().min(1).max(128),
    entries: z.array(descriptionConversionEntrySchema).min(1).max(50),
  })
  .refine(
    ({ entries }) =>
      entries.reduce((length, { expected }) => length + expected.length, 0) <= 524_288,
  );

export interface DescriptionConversionRequest {
  readonly operationId: string;
  readonly action: "replace" | "undo";
}

export type DescriptionConversionResponse =
  | { readonly kind: "replaced" | "source_conflict"; readonly canUndo: boolean }
  | { readonly kind: "undone" }
  | { readonly kind: "rejected"; readonly message: string };

export const descriptionConversionRequestSchema: z.ZodType<DescriptionConversionRequest> =
  z.strictObject({
    operationId: z.string().min(1).max(128),
    action: z.enum(["replace", "undo"]),
  });

export const descriptionConversionResponseSchema: z.ZodType<DescriptionConversionResponse> =
  z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("replaced"), canUndo: z.boolean() }),
    z.object({ kind: z.literal("source_conflict"), canUndo: z.boolean() }),
    z.object({ kind: z.literal("undone") }),
    z.object({ kind: z.literal("rejected"), message: z.string() }),
  ]);

export interface DescriptionConversionBatch {
  readonly source: DescriptionConversionSource;
  readonly actorId: string;
  readonly tasks: readonly { readonly id: string; readonly title: string }[];
  readonly undone: boolean;
}
