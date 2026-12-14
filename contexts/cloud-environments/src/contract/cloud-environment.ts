import { environmentLinkGenerationSchema, MAX_ENVIRONMENT_NAME } from "@sigo/relay/contract";
import { z } from "zod";

import {
  cloudEnvironmentStateSchema,
  cloudPlanTierSchema,
  environmentKeyPattern,
  uuidPattern,
} from "./core.ts";

export const createCloudEnvironmentRequestSchema: z.ZodObject<{
  environmentId: z.ZodString;
  name: z.ZodString;
  publicKey: z.ZodOptional<z.ZodString>;
}> = z.object({
  environmentId: z.string().regex(uuidPattern),
  name: z.string().trim().min(1).max(MAX_ENVIRONMENT_NAME),
  publicKey: z.string().regex(environmentKeyPattern).optional(),
});
export type CreateCloudEnvironmentRequest = z.infer<typeof createCloudEnvironmentRequestSchema>;

export const cloudEnvironmentStatusSchema: z.ZodObject<{
  environmentId: z.ZodString;
  accountId: z.ZodString;
  state: typeof cloudEnvironmentStateSchema;
  containerInstanceId: z.ZodNullable<z.ZodString>;
  startedAt: z.ZodNullable<z.ZodNumber>;
  hibernatedAt: z.ZodNullable<z.ZodNumber>;
  lastHeartbeatAt: z.ZodNullable<z.ZodNumber>;
  nextWakeAt: z.ZodNullable<z.ZodNumber>;
  activeBackupKey: z.ZodNullable<z.ZodString>;
  quotaExhausted: z.ZodBoolean;
}> = z.object({
  environmentId: z.string().regex(uuidPattern),
  accountId: z.string().min(1).max(128),
  state: cloudEnvironmentStateSchema,
  containerInstanceId: z.string().nullable(),
  startedAt: z.number().int().nullable(),
  hibernatedAt: z.number().int().nullable(),
  lastHeartbeatAt: z.number().int().nullable(),
  nextWakeAt: z.number().int().nullable(),
  activeBackupKey: z.string().nullable(),
  quotaExhausted: z.boolean(),
});
export type CloudEnvironmentStatus = z.infer<typeof cloudEnvironmentStatusSchema>;

export const cloudWakeRequestSchema: z.ZodObject<{
  reason: z.ZodOptional<z.ZodString>;
  linkGeneration: z.ZodOptional<typeof environmentLinkGenerationSchema>;
}> = z.object({
  reason: z.string().min(1).max(64).optional(),
  linkGeneration: environmentLinkGenerationSchema.optional(),
});
export type CloudWakeRequest = z.infer<typeof cloudWakeRequestSchema>;

export const cloudHibernateRequestSchema: z.ZodObject<{
  nextWakeAt: z.ZodOptional<z.ZodNullable<z.ZodNumber>>;
  runtimeSecondsDelta: z.ZodOptional<z.ZodNumber>;
  settlementId: z.ZodOptional<z.ZodString>;
}> = z.object({
  nextWakeAt: z.number().int().nonnegative().nullable().optional(),
  runtimeSecondsDelta: z.number().int().nonnegative().max(86_400).optional(),
  settlementId: z.string().min(8).max(128).optional(),
});
export type CloudHibernateRequest = z.infer<typeof cloudHibernateRequestSchema>;

export const cloudHeartbeatRequestSchema: z.ZodObject<{
  runtimeSecondsDelta: z.ZodOptional<z.ZodNumber>;
  settlementId: z.ZodOptional<z.ZodString>;
  nextWakeAt: z.ZodOptional<z.ZodNullable<z.ZodNumber>>;
}> = z.object({
  runtimeSecondsDelta: z.number().int().nonnegative().max(86_400).optional(),
  settlementId: z.string().min(8).max(128).optional(),
  nextWakeAt: z.number().int().nonnegative().nullable().optional(),
});
export type CloudHeartbeatRequest = z.infer<typeof cloudHeartbeatRequestSchema>;

export const updateCloudPlanRequestSchema: z.ZodObject<{
  plan: typeof cloudPlanTierSchema;
  dailyLimitSeconds: z.ZodOptional<z.ZodNumber>;
}> = z.object({
  plan: cloudPlanTierSchema,
  dailyLimitSeconds: z.number().int().nonnegative().optional(),
});
export type UpdateCloudPlanRequest = z.infer<typeof updateCloudPlanRequestSchema>;

export const cloudEnvironmentSummarySchema: z.ZodObject<{
  environmentId: z.ZodString;
  name: z.ZodString;
  state: typeof cloudEnvironmentStateSchema;
  activeBackupKey: z.ZodNullable<z.ZodString>;
  updatedAt: z.ZodNumber;
}> = z.object({
  environmentId: z.string().regex(uuidPattern),
  name: z.string(),
  state: cloudEnvironmentStateSchema,
  activeBackupKey: z.string().nullable(),
  updatedAt: z.number().int(),
});
export type CloudEnvironmentSummary = z.infer<typeof cloudEnvironmentSummarySchema>;

export const cloudUsageSummarySchema: z.ZodObject<{
  accountId: z.ZodString;
  day: z.ZodString;
  plan: typeof cloudPlanTierSchema;
  limitSeconds: z.ZodNumber;
  usedSeconds: z.ZodNumber;
  remainingSeconds: z.ZodNumber;
  usageRatio: z.ZodNumber;
  warning80: z.ZodBoolean;
  exhausted: z.ZodBoolean;
  resetsAt: z.ZodString;
  environments: z.ZodArray<typeof cloudEnvironmentSummarySchema>;
}> = z.object({
  accountId: z.string(),
  day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  plan: cloudPlanTierSchema,
  limitSeconds: z.number().int().nonnegative(),
  usedSeconds: z.number().int().nonnegative(),
  remainingSeconds: z.number().int().nonnegative(),
  usageRatio: z.number().nonnegative(),
  warning80: z.boolean(),
  exhausted: z.boolean(),
  resetsAt: z.string(),
  environments: z.array(cloudEnvironmentSummarySchema),
});
export type CloudUsageSummary = z.infer<typeof cloudUsageSummarySchema>;
