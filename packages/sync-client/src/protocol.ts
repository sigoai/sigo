import { z } from "zod";

export const syncRoleSchema: z.ZodString = z.string();
export type SyncRole = string;

export const syncChangeOpSchema: z.ZodEnum<{ upsert: "upsert"; delete: "delete" }> = z.enum([
  "upsert",
  "delete",
]);
export type SyncChangeOp = z.infer<typeof syncChangeOpSchema>;

export const syncChangeRecordSchema: z.ZodObject<{
  seq: z.ZodNumber;
  collection: z.ZodString;
  op: typeof syncChangeOpSchema;
  entityId: z.ZodString;
  payload: z.ZodUnknown;
  actorAccountId: z.ZodNullable<z.ZodString>;
  createdAt: z.ZodNumber;
}> = z.object({
  seq: z.number().int().positive(),
  collection: z.string().min(1),
  op: syncChangeOpSchema,
  entityId: z.string().min(1),
  payload: z.unknown(),
  actorAccountId: z.string().nullable(),
  createdAt: z.number().int(),
});
export type SyncChangeRecord = z.infer<typeof syncChangeRecordSchema>;

export const syncSnapshotPhaseSchema: z.ZodEnum<{ open: "open"; closed: "closed" }> = z.enum([
  "open",
  "closed",
]);
export type SyncSnapshotPhase = z.infer<typeof syncSnapshotPhaseSchema>;

export const syncSnapshotCollectionSchema: z.ZodObject<{
  collection: z.ZodString;
  phase: z.ZodOptional<typeof syncSnapshotPhaseSchema>;
  items: z.ZodArray<z.ZodUnknown>;
}> = z.object({
  collection: z.string().min(1),
  phase: syncSnapshotPhaseSchema.optional(),
  items: z.array(z.unknown()),
});
export type SyncSnapshotCollection = z.infer<typeof syncSnapshotCollectionSchema>;

export const syncEventSchema: z.ZodDiscriminatedUnion<
  readonly [
    z.ZodObject<{
      type: z.ZodLiteral<"snapshot_start">;
      seq: z.ZodNumber;
      scopeKey: z.ZodOptional<z.ZodString>;
      totalCount: z.ZodNumber;
    }>,
    z.ZodObject<{
      type: z.ZodLiteral<"snapshot_chunk">;
      collection: z.ZodString;
      phase: z.ZodOptional<typeof syncSnapshotPhaseSchema>;
      items: z.ZodArray<z.ZodUnknown>;
    }>,
    z.ZodObject<{
      type: z.ZodLiteral<"snapshot_end">;
      seq: z.ZodNumber;
    }>,
    z.ZodObject<{
      type: z.ZodLiteral<"delta">;
      change: typeof syncChangeRecordSchema;
    }>,
    z.ZodObject<{
      type: z.ZodLiteral<"caught_up">;
      seq: z.ZodNumber;
      scopeKey: z.ZodOptional<z.ZodString>;
      role: z.ZodOptional<z.ZodNullable<typeof syncRoleSchema>>;
    }>,
    z.ZodObject<{
      type: z.ZodLiteral<"metadata_updated">;
      scopeKey: z.ZodString;
      role: typeof syncRoleSchema;
    }>,
  ],
  "type"
> = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("snapshot_start"),
    seq: z.number().int().min(0),
    scopeKey: z.string().optional(),
    totalCount: z.number().int().min(0),
  }),
  z.object({
    type: z.literal("snapshot_chunk"),
    collection: z.string().min(1),
    phase: syncSnapshotPhaseSchema.optional(),
    items: z.array(z.unknown()),
  }),
  z.object({
    type: z.literal("snapshot_end"),
    seq: z.number().int().min(0),
  }),
  z.object({
    type: z.literal("delta"),
    change: syncChangeRecordSchema,
  }),
  z.object({
    type: z.literal("caught_up"),
    seq: z.number().int().min(0),
    scopeKey: z.string().optional(),
    role: syncRoleSchema.nullable().optional(),
  }),
  z.object({
    type: z.literal("metadata_updated"),
    scopeKey: z.string(),
    role: syncRoleSchema,
  }),
]);
export type SyncEvent = z.infer<typeof syncEventSchema>;

export const syncInputSchema: z.ZodObject<{
  sinceSeq: z.ZodNumber;
}> = z.object({
  sinceSeq: z.number().int().min(0),
});
export type SyncInput = z.infer<typeof syncInputSchema>;

export const syncMutateInputSchema: z.ZodObject<{
  mutationId: z.ZodString;
  type: z.ZodString;
  payload: z.ZodUnknown;
}> = z.object({
  mutationId: z.string().min(1).max(128),
  type: z.string().min(1).max(128),
  payload: z.unknown(),
});
export type SyncMutateInput = z.infer<typeof syncMutateInputSchema>;

export const syncMutateOutputSchema: z.ZodObject<{
  mutationId: z.ZodString;
  seq: z.ZodNumber;
  result: z.ZodUnknown;
  changes: z.ZodArray<typeof syncChangeRecordSchema>;
  deduplicated: z.ZodBoolean;
}> = z.object({
  mutationId: z.string(),
  seq: z.number().int().min(0),
  result: z.unknown(),
  changes: z.array(syncChangeRecordSchema),
  deduplicated: z.boolean(),
});
export type SyncMutateOutput = z.infer<typeof syncMutateOutputSchema>;

export const syncQueryInputSchema: z.ZodObject<{
  type: z.ZodString;
  payload: z.ZodUnknown;
}> = z.object({
  type: z.string().min(1).max(128),
  payload: z.unknown(),
});
export type SyncQueryInput = z.infer<typeof syncQueryInputSchema>;

export const syncQueryOutputSchema: z.ZodObject<{
  result: z.ZodUnknown;
}> = z.object({
  result: z.unknown(),
});
export type SyncQueryOutput = z.infer<typeof syncQueryOutputSchema>;
