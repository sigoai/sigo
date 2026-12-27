import { z } from "zod";

import {
  ROUTINE_PROPOSAL_ACTIONS,
  botIdPattern,
  conditionStateKindSchema,
  routineIdPattern,
  routineModelSlotSchema,
  routineTriggerKindSchema,
  routineTriggerSchema,
  type ConditionStateKind,
  type RoutineModelSlot,
  type RoutineProposalAction,
  type RoutineTrigger,
  type RoutineTriggerKind,
} from "./contract-triggers.ts";

/** Migration namespace for the `@sigo/routines` bounded context (ADR-0031). */
// ---- Condition State, Routine Summary & Output Records ----

export interface ConditionStateSnapshot {
  readonly state: ConditionStateKind;
  readonly baselineValue: number | null;
  readonly lastValue: number | null;
  readonly lastFingerprint: string | null;
  readonly lastCheckedAt: number | null;
  readonly triggeredAt: number | null;
  readonly rearmedAt: number | null;
  readonly consecutiveErrors: number;
  readonly lastError: string | null;
}

export const conditionStateSnapshotSchema: z.ZodType<ConditionStateSnapshot> = z.object({
  state: conditionStateKindSchema,
  baselineValue: z.number().finite().nullable(),
  lastValue: z.number().finite().nullable(),
  lastFingerprint: z.string().max(512).nullable(),
  lastCheckedAt: z.number().int().nullable(),
  triggeredAt: z.number().int().nullable(),
  rearmedAt: z.number().int().nullable(),
  consecutiveErrors: z.number().int().nonnegative(),
  lastError: z.string().max(1000).nullable(),
});

export interface RoutineSummary {
  readonly id: string;
  readonly environmentId: string;
  readonly botId: string;
  readonly name: string;
  readonly instructions: string;
  /** `null` when the condition has nothing left to watch. The Routine is off until it gets a trigger. */
  readonly trigger: RoutineTrigger | null;
  readonly modelSlot: RoutineModelSlot;
  readonly enabled: boolean;
  readonly cooldownMs: number;
  readonly lastNotifiedAt: number | null;
  readonly lastFiredAt: number | null;
  readonly nextRunAt: number | null;
  readonly version: number;
  readonly conditionState?: ConditionStateSnapshot | undefined;
  readonly createdAt: number;
  readonly updatedAt: number;
  /** Why Sigo turned the Routine off, and what to do next. */
  readonly disabledReason: string | null;
}

export const routineSummarySchema: z.ZodType<RoutineSummary> = z.object({
  id: z.string().regex(routineIdPattern),
  environmentId: z.string().min(1).max(128),
  botId: z.string().regex(botIdPattern),
  name: z.string().trim().min(1).max(120),
  instructions: z.string().trim().min(1).max(4000),
  trigger: routineTriggerSchema.nullable(),
  modelSlot: routineModelSlotSchema,
  enabled: z.boolean(),
  cooldownMs: z
    .number()
    .int()
    .nonnegative()
    .max(7 * 24 * 60 * 60 * 1000),
  lastNotifiedAt: z.number().int().nullable(),
  lastFiredAt: z.number().int().nullable(),
  nextRunAt: z.number().int().nullable(),
  version: z.number().int().positive(),
  conditionState: conditionStateSnapshotSchema.optional(),
  createdAt: z.number().int(),
  updatedAt: z.number().int(),
  disabledReason: z.string().max(1000).nullable(),
});

export interface RoutineOutputRecord {
  readonly id: string;
  readonly routineId: string;
  readonly botId: string;
  readonly turnId: string | null;
  readonly triggerKind: RoutineTriggerKind;
  readonly triggerSummary: string;
  readonly outputText: string;
  readonly modelSlot: RoutineModelSlot;
  readonly tainted: boolean;
  readonly pushSuppressedReason: "cooldown" | "bot_muted" | "paused" | null;
  readonly createdAt: number;
}

export const routineOutputRecordSchema: z.ZodType<RoutineOutputRecord> = z.object({
  id: z.string().min(1).max(128),
  routineId: z.string().regex(routineIdPattern),
  botId: z.string().regex(botIdPattern),
  turnId: z.string().min(1).max(128).nullable(),
  triggerKind: routineTriggerKindSchema,
  triggerSummary: z.string().max(1000),
  outputText: z.string().max(16_000),
  modelSlot: routineModelSlotSchema,
  tainted: z.boolean(),
  pushSuppressedReason: z.enum(["cooldown", "bot_muted", "paused"]).nullable(),
  createdAt: z.number().int(),
});

// ---- Conversational SettingsCard (`settingKind: "automation"`) ----

export interface AutomationSettingDetails {
  readonly proposalId: string;
  readonly action: RoutineProposalAction;
  readonly routineId?: string | undefined;
  readonly expectedVersion?: number | undefined;
  readonly name: string;
  readonly triggerKind: RoutineTriggerKind;
  readonly triggerSummary: string;
  readonly instructions: string;
  readonly modelSlot: RoutineModelSlot;
  readonly cooldownMs: number;
  readonly enabled?: boolean | undefined;
}

export const automationSettingDetailsSchema: z.ZodType<AutomationSettingDetails> = z.object({
  proposalId: z.string().min(1).max(128),
  action: z.enum(ROUTINE_PROPOSAL_ACTIONS),
  routineId: z.string().regex(routineIdPattern).optional(),
  expectedVersion: z.number().int().positive().optional(),
  name: z.string().min(1).max(120),
  triggerKind: routineTriggerKindSchema,
  triggerSummary: z.string().min(1).max(400),
  instructions: z.string().min(1).max(4000),
  modelSlot: routineModelSlotSchema,
  cooldownMs: z.number().int().nonnegative(),
  enabled: z.boolean().optional(),
});

export interface AutomationSettingCardPayload {
  readonly title: string;
  readonly prompt: string;
  readonly settingKind: "automation";
  readonly primaryLabel: string;
  readonly secondaryLabel: string;
  readonly details: Record<string, unknown>;
}

/** Build a `SettingDecisionPayload`-compatible payload for a Bot-proposed Routine mutation. */
export function buildAutomationSettingPayload(
  details: AutomationSettingDetails,
): AutomationSettingCardPayload {
  const actionTitle =
    details.action === "create"
      ? `Create routine: ${details.name}`
      : details.action === "delete"
        ? `Delete routine: ${details.name}`
        : details.action === "toggle"
          ? `${details.enabled ? "Enable" : "Disable"} routine: ${details.name}`
          : `Update routine: ${details.name}`;

  const primaryLabel =
    details.action === "create"
      ? "Create routine"
      : details.action === "delete"
        ? "Delete routine"
        : details.action === "toggle"
          ? details.enabled
            ? "Enable routine"
            : "Disable routine"
          : "Apply changes";

  const prompt =
    details.action === "create"
      ? `Confirm this ${details.triggerKind} automation to add it to Triggers and automations.`
      : details.action === "delete"
        ? `Confirm removing "${details.name}" from Triggers and automations.`
        : `Review and confirm the proposed update to "${details.name}".`;

  return {
    title: actionTitle.slice(0, 200),
    prompt,
    settingKind: "automation",
    primaryLabel,
    secondaryLabel: "Cancel",
    details: { ...details },
  };
}
