import { sealedWebhookDeliverySchema } from "@sigo/cloud-environments/contract";
import { z } from "zod";

import {
  botIdPattern,
  conditionStateKindSchema,
  routineIdPattern,
  routineModelSlotSchema,
  routineTriggerInputSchema,
  type ConditionStateKind,
  type RoutineModelSlot,
  type RoutineTriggerInput,
} from "./contract-triggers.ts";
import {
  routineOutputRecordSchema,
  routineSummarySchema,
  type RoutineOutputRecord,
  type RoutineSummary,
} from "./contract-types.ts";

/** Migration namespace for the `@sigo/routines` bounded context (ADR-0031). */
// ---- API Request & Response Schemas ----

export interface ListRoutinesRequest {
  readonly botId?: string | undefined;
}
export const listRoutinesRequestSchema: z.ZodType<ListRoutinesRequest> = z.object({
  botId: z.string().regex(botIdPattern).optional(),
});

export interface ListRoutinesResponse {
  readonly routines: readonly RoutineSummary[];
  readonly notificationsMuted: boolean;
  readonly nextScheduledWakeAt: number | null;
}
export const listRoutinesResponseSchema: z.ZodType<ListRoutinesResponse> = z.object({
  routines: z.array(routineSummarySchema),
  notificationsMuted: z.boolean(),
  nextScheduledWakeAt: z.number().int().nullable(),
});

export interface GetRoutineRequest {
  readonly routineId: string;
}
export const getRoutineRequestSchema: z.ZodType<GetRoutineRequest> = z.object({
  routineId: z.string().regex(routineIdPattern),
});

export interface GetRoutineResponse {
  readonly routine: RoutineSummary;
  readonly outputs: readonly RoutineOutputRecord[];
}
export const getRoutineResponseSchema: z.ZodType<GetRoutineResponse> = z.object({
  routine: routineSummarySchema,
  outputs: z.array(routineOutputRecordSchema),
});

export interface CreateRoutineRequest {
  readonly botId: string;
  readonly name: string;
  readonly instructions: string;
  readonly trigger: RoutineTriggerInput;
  readonly modelSlot?: RoutineModelSlot | undefined;
  readonly enabled?: boolean | undefined;
  readonly cooldownMs?: number | undefined;
}
export const createRoutineRequestSchema: z.ZodType<CreateRoutineRequest> = z.object({
  botId: z.string().regex(botIdPattern),
  name: z.string().trim().min(1).max(120),
  instructions: z.string().trim().min(1).max(4000),
  trigger: routineTriggerInputSchema,
  modelSlot: routineModelSlotSchema.optional(),
  enabled: z.boolean().optional(),
  cooldownMs: z
    .number()
    .int()
    .nonnegative()
    .max(7 * 24 * 60 * 60 * 1000)
    .optional(),
});

export interface CreateRoutineResponse {
  readonly routine: RoutineSummary;
  /** Displayed ONCE on Webhook creation; never persisted or returned on subsequent reads. */
  readonly oneTimeWebhookUrl?: string | undefined;
}
export const createRoutineResponseSchema: z.ZodType<CreateRoutineResponse> = z.object({
  routine: routineSummarySchema,
  oneTimeWebhookUrl: z.string().url().max(512).optional(),
});

export interface UpdateRoutineRequest {
  readonly routineId: string;
  readonly expectedVersion?: number | undefined;
  readonly name?: string | undefined;
  readonly instructions?: string | undefined;
  readonly trigger?: RoutineTriggerInput | undefined;
  readonly modelSlot?: RoutineModelSlot | undefined;
  readonly enabled?: boolean | undefined;
  readonly cooldownMs?: number | undefined;
  readonly rotateWebhookToken?: boolean | undefined;
}
export const updateRoutineRequestSchema: z.ZodType<UpdateRoutineRequest> = z.object({
  routineId: z.string().regex(routineIdPattern),
  expectedVersion: z.number().int().positive().optional(),
  name: z.string().trim().min(1).max(120).optional(),
  instructions: z.string().trim().min(1).max(4000).optional(),
  trigger: routineTriggerInputSchema.optional(),
  modelSlot: routineModelSlotSchema.optional(),
  enabled: z.boolean().optional(),
  cooldownMs: z
    .number()
    .int()
    .nonnegative()
    .max(7 * 24 * 60 * 60 * 1000)
    .optional(),
  rotateWebhookToken: z.boolean().optional(),
});

export interface UpdateRoutineResponse {
  readonly routine: RoutineSummary;
  /** Returned ONCE only when `rotateWebhookToken` is true or converting trigger kind to `webhook`. */
  readonly oneTimeWebhookUrl?: string | undefined;
}
export const updateRoutineResponseSchema: z.ZodType<UpdateRoutineResponse> = z.object({
  routine: routineSummarySchema,
  oneTimeWebhookUrl: z.string().url().max(512).optional(),
});

export interface ToggleRoutineRequest {
  readonly routineId: string;
  readonly enabled: boolean;
  readonly expectedVersion?: number | undefined;
}
export const toggleRoutineRequestSchema: z.ZodType<ToggleRoutineRequest> = z.object({
  routineId: z.string().regex(routineIdPattern),
  enabled: z.boolean(),
  expectedVersion: z.number().int().positive().optional(),
});

export interface ToggleRoutineResponse {
  readonly routine: RoutineSummary;
}
export const toggleRoutineResponseSchema: z.ZodType<ToggleRoutineResponse> = z.object({
  routine: routineSummarySchema,
});

export interface DeleteRoutineRequest {
  readonly routineId: string;
  readonly expectedVersion?: number | undefined;
}
export const deleteRoutineRequestSchema: z.ZodType<DeleteRoutineRequest> = z.object({
  routineId: z.string().regex(routineIdPattern),
  expectedVersion: z.number().int().positive().optional(),
});

export interface DeleteRoutineResponse {
  readonly deleted: true;
  readonly routineId: string;
}
export const deleteRoutineResponseSchema: z.ZodType<DeleteRoutineResponse> = z.object({
  deleted: z.literal(true),
  routineId: z.string().regex(routineIdPattern),
});

export interface RunRoutineNowRequest {
  readonly routineId: string;
  readonly triggerSummary?: string | undefined;
}
export const runRoutineNowRequestSchema: z.ZodType<RunRoutineNowRequest> = z.object({
  routineId: z.string().regex(routineIdPattern),
  triggerSummary: z.string().trim().min(1).max(400).optional(),
});

export interface RunRoutineNowResponse {
  readonly executed: boolean;
  readonly queued: boolean;
  readonly turnId?: string | undefined;
  readonly output?: RoutineOutputRecord | undefined;
  readonly reason?: string | undefined;
}
export const runRoutineNowResponseSchema: z.ZodType<RunRoutineNowResponse> = z.object({
  executed: z.boolean(),
  queued: z.boolean(),
  turnId: z.string().min(1).max(128).optional(),
  output: routineOutputRecordSchema.optional(),
  reason: z.string().max(400).optional(),
});

export interface CheckConditionsRequest {
  readonly botId?: string | undefined;
  readonly routineId?: string | undefined;
  readonly force?: boolean | undefined;
}
export const checkConditionsRequestSchema: z.ZodType<CheckConditionsRequest> = z.object({
  botId: z.string().regex(botIdPattern).optional(),
  routineId: z.string().regex(routineIdPattern).optional(),
  force: z.boolean().optional(),
});

export interface ConditionCheckOutcome {
  readonly routineId: string;
  readonly state: ConditionStateKind;
  readonly fired: boolean;
  readonly rearmed: boolean;
  readonly value: number | null;
  readonly fingerprint: string | null;
  readonly error?: string | undefined;
}
export const conditionCheckOutcomeSchema: z.ZodType<ConditionCheckOutcome> = z.object({
  routineId: z.string().regex(routineIdPattern),
  state: conditionStateKindSchema,
  fired: z.boolean(),
  rearmed: z.boolean(),
  value: z.number().finite().nullable(),
  fingerprint: z.string().nullable(),
  error: z.string().max(1000).optional(),
});

export interface CheckConditionsResponse {
  readonly checked: readonly ConditionCheckOutcome[];
}
export const checkConditionsResponseSchema: z.ZodType<CheckConditionsResponse> = z.object({
  checked: z.array(conditionCheckOutcomeSchema),
});

export interface IngestSealedWebhookRequest {
  readonly delivery: z.infer<typeof sealedWebhookDeliverySchema>;
}
export const ingestSealedWebhookRequestSchema: z.ZodType<IngestSealedWebhookRequest> = z.object({
  delivery: sealedWebhookDeliverySchema,
});

export interface IngestSealedWebhookResponse {
  readonly outcome:
    | "processed"
    | "coalesced"
    | "duplicate"
    | "expired"
    | "rejected_hmac"
    | "ignored";
  readonly ack: boolean;
  readonly routineId?: string | undefined;
  readonly turnId?: string | undefined;
  readonly coalescedCount?: number | undefined;
}
export const ingestSealedWebhookResponseSchema: z.ZodType<IngestSealedWebhookResponse> = z.object({
  outcome: z.enum(["processed", "coalesced", "duplicate", "expired", "rejected_hmac", "ignored"]),
  ack: z.boolean(),
  routineId: z.string().regex(routineIdPattern).optional(),
  turnId: z.string().min(1).max(128).optional(),
  coalescedCount: z.number().int().positive().optional(),
});

export interface SetBotRoutineMuteRequest {
  readonly botId: string;
  readonly muted: boolean;
}
export const setBotRoutineMuteRequestSchema: z.ZodType<SetBotRoutineMuteRequest> = z.object({
  botId: z.string().regex(botIdPattern),
  muted: z.boolean(),
});

export interface SetBotRoutineMuteResponse {
  readonly botId: string;
  readonly notificationsMuted: boolean;
}
export const setBotRoutineMuteResponseSchema: z.ZodType<SetBotRoutineMuteResponse> = z.object({
  botId: z.string().regex(botIdPattern),
  notificationsMuted: z.boolean(),
});

export interface ClaimProposalWebhookUrlRequest {
  readonly cardId: string;
}
export const claimProposalWebhookUrlRequestSchema: z.ZodType<ClaimProposalWebhookUrlRequest> =
  z.object({
    cardId: z.string().min(1).max(128),
  });

export interface ClaimProposalWebhookUrlResponse {
  readonly oneTimeWebhookUrl: string | null;
  readonly routineId: string | null;
}
export const claimProposalWebhookUrlResponseSchema: z.ZodType<ClaimProposalWebhookUrlResponse> =
  z.object({
    oneTimeWebhookUrl: z.string().url().max(512).nullable(),
    routineId: z.string().regex(routineIdPattern).nullable(),
  });
