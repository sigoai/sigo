import { Fragment } from "@tiptap/pm/model";
import { z } from "zod";

import { getCollabProseMirrorSchema } from "./schema.ts";

const blockIdSchema = z.string().min(1).max(128);

export const descriptionConversionSpanSchema: z.ZodObject<{
  client: z.ZodNumber;
  start: z.ZodNumber;
  end: z.ZodNumber;
}> = z
  .strictObject({
    client: z.number().int().nonnegative().max(0xffff_ffff),
    start: z.number().int().nonnegative(),
    end: z.number().int().positive(),
  })
  .refine(({ start, end }) => start < end);
export type DescriptionConversionSpan = z.infer<typeof descriptionConversionSpanSchema>;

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
  readonly spans?: readonly DescriptionConversionSpan[] | undefined;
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
    spans: z.array(descriptionConversionSpanSchema).min(1).max(1024).optional(),
  })
  .refine(
    ({ from, to, startAnchor, endAnchor, spans, expected, itemId, itemType, itemChecked }) => {
      if (from >= to || Boolean(startAnchor) !== Boolean(endAnchor)) return false;
      if (
        itemId
          ? !itemType || itemChecked === undefined || from !== 0
          : itemType || itemChecked !== undefined
      ) {
        return false;
      }
      if (
        spans &&
        (!startAnchor ||
          spans.reduce((size, span) => size + span.end - span.start, 0) !== to - from)
      ) {
        return false;
      }
      try {
        const schema = getCollabProseMirrorSchema();
        const fragment = Fragment.fromJSON(schema, JSON.parse(expected));
        if (fragment.size !== to - from) return false;
        const paragraph = schema.nodes["paragraph"]?.createChecked(null, fragment);
        paragraph?.check();
        return paragraph !== undefined && JSON.stringify(fragment.toJSON()) === expected;
      } catch {
        return false;
      }
    },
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
  | {
      readonly kind: "rejected";
      readonly message: string;
      readonly code?: "guest_read_only" | "invalid_request" | undefined;
    };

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
    z.object({
      kind: z.literal("rejected"),
      message: z.string(),
      code: z.enum(["guest_read_only", "invalid_request"]).optional(),
    }),
  ]);

export type DescriptionConversionWriteAdmission = "allowed" | "read_only" | "source_conflict";

export interface DescriptionConversionBatch {
  readonly source: DescriptionConversionSource;
  readonly actorId: string;
  readonly tasks: readonly { readonly id: string; readonly title: string }[];
  readonly undone: boolean;
  readonly tasksLive: boolean;
}
