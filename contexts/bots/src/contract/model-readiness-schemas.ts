import { z } from "zod";

/**
 * Model readiness of a Bot (ADR-0057, design decision 0122), computed by Host daemon and carried on
 * the Bot view and stream. Mirrors `@sigo/model-access` `ModelReadiness`; the two contexts stay
 * import-free of each other (ADR-0031) and Host daemon wires them.
 */
export const BOT_MODEL_READINESS_STATES = [
  "ready",
  "no_model",
  "not_found",
  "sign_in_required",
  "limit_reached",
  "credential_rejected",
] as const;
export type BotModelReadinessState = (typeof BOT_MODEL_READINESS_STATES)[number];

export const BOT_CODING_PLANS = ["claude-code", "codex", "antigravity"] as const;
export type BotCodingPlan = (typeof BOT_CODING_PLANS)[number];

export type BotModelReadinessFix =
  | { readonly kind: "open_model_settings" }
  | {
      readonly kind: "install";
      readonly codingPlan: BotCodingPlan;
      readonly command?: string | undefined;
      readonly guideUrl: string;
    }
  | { readonly kind: "sign_in"; readonly codingPlan: BotCodingPlan; readonly command: string }
  | { readonly kind: "wait_for_reset"; readonly resetsAt: number | null }
  | { readonly kind: "replace_key"; readonly credentialId?: string | undefined }
  | {
      readonly kind: "add_credit";
      readonly credentialId?: string | undefined;
      readonly providerName?: string | undefined;
      readonly billingUrl?: string | undefined;
    };

export interface BotModelReadiness {
  readonly state: BotModelReadinessState;
  readonly codingPlan?: BotCodingPlan | undefined;
  readonly credentialId?: string | undefined;
  readonly fix: BotModelReadinessFix | null;
  readonly checkedAt: number | null;
}

const botCodingPlanSchema = z.enum(BOT_CODING_PLANS);

export const botModelReadinessSchema: z.ZodType<BotModelReadiness> = z.object({
  state: z.enum(BOT_MODEL_READINESS_STATES),
  codingPlan: botCodingPlanSchema.optional(),
  credentialId: z.string().min(1).max(128).optional(),
  fix: z
    .discriminatedUnion("kind", [
      z.object({ kind: z.literal("open_model_settings") }),
      z.object({
        kind: z.literal("install"),
        codingPlan: botCodingPlanSchema,
        command: z.string().min(1).max(200).optional(),
        guideUrl: z.string().url().max(400),
      }),
      z.object({
        kind: z.literal("sign_in"),
        codingPlan: botCodingPlanSchema,
        command: z.string().min(1).max(200),
      }),
      z.object({ kind: z.literal("wait_for_reset"), resetsAt: z.number().int().nullable() }),
      z.object({
        kind: z.literal("replace_key"),
        credentialId: z.string().min(1).max(128).optional(),
      }),
      z.object({
        kind: z.literal("add_credit"),
        credentialId: z.string().min(1).max(128).optional(),
        providerName: z.string().min(1).max(120).optional(),
        billingUrl: z.string().url().max(400).optional(),
      }),
    ])
    .nullable(),
  checkedAt: z.number().int().nullable(),
});

/** HTTP status of a send refused because the Bot model is not `Ready` (ADR-0057). */
export const BOT_MODEL_NOT_READY_STATUS = 412;

/**
 * Body of a send refused because the Bot model is not `Ready`: no turn ran and nothing was added
 * to the conversation; clients show the fix card for `modelReadiness` (decision 0122).
 */
export interface BotModelNotReadyResponse {
  readonly error: "model_not_ready";
  readonly message: string;
  readonly modelReadiness: BotModelReadiness;
  /** The typed `ModelAccessError` behind the refusal (for example `sign_in_required`). */
  readonly normalizedError?: BotModelAccessError | undefined;
}

/**
 * Normalized `ModelAccessError` of a refused send. Mirrors `@sigo/model-access`
 * `NormalizedModelError` without importing it (ADR-0031); Host daemon fills it.
 */
export interface BotModelAccessError {
  readonly kind: string;
  readonly code: string;
  readonly message: string;
  readonly retryable: boolean;
  readonly billingMode?: string | undefined;
  readonly resetsAt?: number | undefined;
  readonly detail?: string | undefined;
}

export const botModelAccessErrorSchema: z.ZodType<BotModelAccessError> = z.object({
  kind: z.string().min(1).max(80),
  code: z.string().min(1).max(80),
  message: z.string().min(1).max(600),
  retryable: z.boolean(),
  billingMode: z.string().min(1).max(40).optional(),
  resetsAt: z.number().int().positive().optional(),
  detail: z.string().max(1000).optional(),
});

export const botModelNotReadyResponseSchema: z.ZodType<BotModelNotReadyResponse> = z.object({
  error: z.literal("model_not_ready"),
  message: z.string(),
  modelReadiness: botModelReadinessSchema,
  normalizedError: botModelAccessErrorSchema.optional(),
});
