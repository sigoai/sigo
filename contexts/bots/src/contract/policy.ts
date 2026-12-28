import { z } from "zod";

/** Who answers what an agent asks: the Bot where it can, or always the owner. */
export const BOT_AUTONOMY_LEVELS = ["answer_for_me", "ask_everything"] as const;

export type BotAutonomyLevel = (typeof BOT_AUTONOMY_LEVELS)[number];

export const botAutonomyLevelSchema: z.ZodType<BotAutonomyLevel> = z.enum(BOT_AUTONOMY_LEVELS);

/** Canonical IDs of the default non-delegable Guardrails enabled on every new Bot (Decision 0052). */
export const DEFAULT_GUARDRAIL_IDS = ["merge_main", "signin_2fa"] as const;

export type DefaultGuardrailId = (typeof DEFAULT_GUARDRAIL_IDS)[number];

/** Guardrail rule attached to a Bot; always non-delegable regardless of AutonomyLevel. */
export interface BotGuardrailRule {
  readonly id: string;
  readonly label: string;
  readonly description: string;
  readonly enabled: boolean;
  readonly nonDelegable: true;
  readonly pattern?: string | undefined;
}

export const botGuardrailRuleSchema: z.ZodType<BotGuardrailRule> = z.object({
  id: z.string().min(1).max(64),
  label: z.string().min(1).max(160),
  description: z.string().min(1).max(400),
  enabled: z.boolean(),
  nonDelegable: z.literal(true),
  pattern: z.string().min(1).max(256).optional(),
});

const PLAIN_NAMES: ReadonlyMap<string, string> = new Map([
  ["No unapproved merge to main branch", "Merging into main"],
  ["Pause on sign-in or 2FA prompt", "Signing in, or a code for it"],
]);

/** What a guardrail brings to its owner, in plain words. A rule of their own keeps its name. */
export function guardrailName(label: string): string {
  return PLAIN_NAMES.get(label) ?? label;
}

/** Build a fresh copy of the default non-delegable guardrails enabled on new Bots. */
export function createDefaultBotGuardrails(): readonly BotGuardrailRule[] {
  return [
    {
      id: "merge_main",
      label: "No unapproved merge to main branch",
      description: "Merging or pushing directly to the main branch requires explicit approval.",
      enabled: true,
      nonDelegable: true,
    },
    {
      id: "signin_2fa",
      label: "Pause on sign-in or 2FA prompt",
      description: "Authentication, OAuth, password, and 2FA prompts always pause for you.",
      enabled: true,
      nonDelegable: true,
    },
  ];
}
