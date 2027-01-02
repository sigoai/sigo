import { z } from "zod";

import { messageSourceSchema, type MessageSource } from "./message-source.ts";

// ---- DecisionCard Wire Shapes ----

export const BOT_DECISION_KINDS = [
  "question",
  "guardrail",
  "delivery",
  "error",
  "setting",
  "connector",
  "new_bot",
] as const;

export type BotDecisionKind = (typeof BOT_DECISION_KINDS)[number];

export const botDecisionKindSchema: z.ZodType<BotDecisionKind> = z.enum(BOT_DECISION_KINDS);

export const BOT_DECISION_STATUSES = ["pending", "answered", "expired", "superseded"] as const;
export type BotDecisionStatus = (typeof BOT_DECISION_STATUSES)[number];
export const botDecisionStatusSchema: z.ZodType<BotDecisionStatus> = z.enum(BOT_DECISION_STATUSES);

export interface QuestionDecisionOption {
  readonly key: string;
  readonly label: string;
  readonly description?: string | undefined;
}

export const questionDecisionOptionSchema: z.ZodType<QuestionDecisionOption> = z.object({
  key: z.string().min(1).max(8),
  label: z.string().min(1).max(240),
  description: z.string().min(1).max(400).optional(),
});

interface TaskProposal {
  readonly description: string;
  readonly checklist: readonly string[];
}

const taskProposalSchema: z.ZodType<TaskProposal> = z.object({
  description: z.string().min(1).max(40000),
  checklist: z.array(z.string().min(1).max(40000)).min(1),
});

export interface QuestionDecisionPayload {
  readonly proposal?: TaskProposal | undefined;
  readonly title: string;
  readonly prompt: string;
  /** Empty when there is nothing to pick, and only a typed reply is offered. */
  readonly options: readonly QuestionDecisionOption[];
  readonly answerableOn: "typing" | "trusted_device";
  readonly allowFreeText?: boolean | undefined;
  /** Only on answered cards from before Attempts: several questions that got one answer (`picks`). */
  readonly questions?:
    | readonly { readonly options: readonly QuestionDecisionOption[] }[]
    | undefined;
}

export const questionDecisionPayloadSchema: z.ZodType<QuestionDecisionPayload> = z
  .object({
    title: z.string().min(1).max(200),
    prompt: z.string().min(1).max(2000),
    proposal: taskProposalSchema.optional(),
    options: z.array(questionDecisionOptionSchema).max(10),
    answerableOn: z.enum(["typing", "trusted_device"]),
    allowFreeText: z.boolean().optional(),
    questions: z
      .array(z.object({ options: z.array(questionDecisionOptionSchema).max(10) }))
      .max(8)
      .optional(),
  })
  .refine(
    ({ proposal, answerableOn, allowFreeText, options }) =>
      !proposal ||
      (answerableOn === "trusted_device" &&
        allowFreeText === false &&
        options.length === 2 &&
        options[0]?.key === "start" &&
        options[1]?.key === "decline"),
  );

export type QuestionDecisionAnswer =
  | {
      readonly kind: "option";
      readonly optionKey: string;
      readonly label: string;
      readonly fullTextOpened?: boolean | undefined;
    }
  | { readonly kind: "text"; readonly text: string };

export const questionDecisionAnswerSchema: z.ZodType<QuestionDecisionAnswer> = z.discriminatedUnion(
  "kind",
  [
    z.object({
      kind: z.literal("option"),
      fullTextOpened: z.boolean().optional(),
      optionKey: z.string().min(1).max(8),
      label: z.string().min(1).max(240),
    }),
    z.object({
      kind: z.literal("text"),
      text: z.string().trim().min(1).max(4000),
    }),
  ],
);

/** What a settled question card holds. `picks` has the option keys of each question in order. */
export type SettledQuestionAnswer = (
  | QuestionDecisionAnswer
  | { readonly kind: "picks"; readonly picks: readonly (readonly string[])[] }
) & { readonly source: MessageSource };

export const settledQuestionAnswerSchema: z.ZodType<SettledQuestionAnswer> = z.intersection(
  z.union([
    questionDecisionAnswerSchema,
    z.object({
      kind: z.literal("picks"),
      picks: z.array(z.array(z.string().min(1).max(8)).max(10)).max(8),
    }),
  ]),
  z.object({ source: messageSourceSchema }),
);

/** One value that approving uses, whole; hidden characters stand as code points. */
export interface ApprovalField {
  readonly label: string;
  readonly value: string;
}

export interface GuardrailDecisionPayload {
  readonly title: string;
  readonly ruleId: string;
  readonly ruleLabel: string;
  /** The action as one text, for clients that do not read `fields`; a cut text says so at its end. */
  readonly actionCommand: string;
  /** Everything that approving uses. Absent from older Host daemons and on answered cards. */
  readonly fields?: readonly ApprovalField[] | undefined;
  /** `actionCommand` is cut: the Host daemon takes an approval only with `fullTextOpened`. */
  readonly fullTextRequired?: boolean | undefined;
  readonly detail?: string | undefined;
  readonly toolName?: string | undefined;
}

export const guardrailDecisionPayloadSchema: z.ZodType<GuardrailDecisionPayload> = z.object({
  title: z.string().min(1).max(200),
  ruleId: z.string().min(1).max(64),
  ruleLabel: z.string().min(1).max(240),
  actionCommand: z.string().min(1).max(2000),
  fields: z
    .array(z.object({ label: z.string().min(1).max(200), value: z.string().max(200_000) }))
    .min(1)
    .max(64)
    .optional(),
  fullTextRequired: z.boolean().optional(),
  detail: z.string().max(400).optional(),
  toolName: z.string().min(1).max(128).optional(),
});

export type GuardrailDecisionAnswer =
  /** `fullTextOpened`: the device showed every field whole before it let the user approve. */
  | { readonly decision: "approve"; readonly fullTextOpened?: boolean | undefined }
  | { readonly decision: "reject"; readonly note?: string | undefined };

export const guardrailDecisionAnswerSchema: z.ZodType<GuardrailDecisionAnswer> =
  z.discriminatedUnion("decision", [
    z.object({ decision: z.literal("approve"), fullTextOpened: z.boolean().optional() }),
    z.object({
      decision: z.literal("reject"),
      note: z.string().trim().max(2000).optional(),
    }),
  ]);

/**
 * Why an `Error` card opened (decision 0122): `model` = the Bot model failed mid-turn (exit, no first reply in time,
 * or no output for too long); `interrupted` = the turn was cut off by a Host daemon or computer restart. Any other
 * card is an old one about a task, and it is settled.
 */
export const ERROR_DECISION_CAUSES = [
  "task",
  "model",
  "interrupted",
  // The older messages could not be summed up, and the next one has no room (decision 0277).
  "context_full",
] as const;
export type ErrorDecisionCause = (typeof ERROR_DECISION_CAUSES)[number];

/** Machine-readable reason a Bot turn failed, shown as the card's cause sentence and recorded in the turn log. */
export const BOT_TURN_FAILURE_CODES = [
  "process_exit",
  "first_event_timeout",
  "idle_timeout",
  "model_access",
  "model_error",
  "auth_failed",
  "unexpected_tool",
  "invalid_key",
  "out_of_credit",
  "limit_reached",
  "interrupted",
  "context_full",
] as const;
export type BotTurnFailureCode = (typeof BOT_TURN_FAILURE_CODES)[number];

export interface ErrorDecisionPayload {
  readonly title: string;
  readonly summary: string;
  readonly meta?: string | undefined;
  readonly cause?: ErrorDecisionCause | undefined;
  /** Bot turn that ended without an answer (`model` / `interrupted` causes). */
  readonly turnId?: string | undefined;
  /** `user_message` item Retry sends again. */
  readonly retryItemId?: string | undefined;
  /** Turn that Retry runs again, for a turn that no message started. */
  readonly retryTurnId?: string | undefined;
  /** Unanswered message text, quoted on `interrupted` cards. */
  readonly quote?: string | undefined;
  readonly failureCode?: BotTurnFailureCode | undefined;
  /** Agent name shown above the last output (for example `codex`). */
  readonly agentLabel?: string | undefined;
  /** Last lines the agent printed before the turn ended. */
  readonly outputTail?: readonly string[] | undefined;
}

export const errorDecisionPayloadSchema: z.ZodType<ErrorDecisionPayload> = z.object({
  title: z.string().min(1).max(200),
  summary: z.string().min(1).max(2000),
  meta: z.string().max(120).optional(),
  cause: z.enum(ERROR_DECISION_CAUSES).optional(),
  turnId: z.string().min(1).max(128).optional(),
  retryItemId: z.string().min(1).max(128).optional(),
  retryTurnId: z.string().min(1).max(128).optional(),
  quote: z.string().max(4000).optional(),
  failureCode: z.enum(BOT_TURN_FAILURE_CODES).optional(),
  agentLabel: z.string().min(1).max(80).optional(),
  outputTail: z.array(z.string().max(400)).max(20).optional(),
});

export type ErrorDecisionAnswer = { readonly decision: "retry" } | { readonly decision: "dismiss" };

export const errorDecisionAnswerSchema: z.ZodType<ErrorDecisionAnswer> = z.discriminatedUnion(
  "decision",
  [z.object({ decision: z.literal("retry") }), z.object({ decision: z.literal("dismiss") })],
);

/** What a settled error card holds; the last two answered an old card about a task. */
export type SettledErrorAnswer =
  | ErrorDecisionAnswer
  | { readonly decision: "retry_direction" }
  | { readonly decision: "cancel_task" };

export const settledErrorAnswerSchema: z.ZodType<SettledErrorAnswer> = z.discriminatedUnion(
  "decision",
  [
    z.object({ decision: z.literal("retry") }),
    z.object({ decision: z.literal("dismiss") }),
    z.object({ decision: z.literal("retry_direction") }),
    z.object({ decision: z.literal("cancel_task") }),
  ],
);

/** An old card about a result, kept as one line of the conversation. `Review` cards took its place. */
export interface DeliveryDecisionPayload {
  readonly title: string;
  readonly prLabel?: string | undefined;
}

export const deliveryDecisionPayloadSchema: z.ZodType<DeliveryDecisionPayload> = z.object({
  title: z.string().min(1).max(200),
  prLabel: z.string().max(120).optional(),
});

export type SettledDeliveryAnswer =
  | { readonly decision: "approve_merge" }
  | { readonly decision: "request_changes"; readonly note: string };

export const settledDeliveryAnswerSchema: z.ZodType<SettledDeliveryAnswer> = z.discriminatedUnion(
  "decision",
  [
    z.object({ decision: z.literal("approve_merge") }),
    z.object({ decision: z.literal("request_changes"), note: z.string() }),
  ],
);

/** Extensible SettingsCard payload schema reserved for Stage 4/5 onboarding & connectors (SIGO-376/377). */
export interface SettingDecisionPayload {
  readonly title: string;
  readonly prompt: string;
  readonly settingKind: "repo" | "connect" | "automation" | "migrate";
  readonly primaryLabel: string;
  readonly secondaryLabel?: string | undefined;
  readonly details?: Record<string, unknown> | undefined;
}

export const settingDecisionPayloadSchema: z.ZodType<SettingDecisionPayload> = z.object({
  title: z.string().min(1).max(200),
  prompt: z.string().min(1).max(2000),
  settingKind: z.enum(["repo", "connect", "automation", "migrate"]),
  primaryLabel: z.string().min(1).max(80),
  secondaryLabel: z.string().min(1).max(80).optional(),
  details: z.record(z.string(), z.unknown()).optional(),
});

export type SettingDecisionAnswer =
  | { readonly decision: "confirm"; readonly selection?: Record<string, unknown> | undefined }
  | { readonly decision: "later" };

export const settingDecisionAnswerSchema: z.ZodType<SettingDecisionAnswer> = z.discriminatedUnion(
  "decision",
  [
    z.object({
      decision: z.literal("confirm"),
      selection: z.record(z.string(), z.unknown()).optional(),
    }),
    z.object({ decision: z.literal("later") }),
  ],
);

/**
 * What a turn waits for before a connector call goes on. `reconnect`: the service ended the sign-in of
 * `connectionId`. `connect`: nobody is signed in to the service on the computer, or the sign-in of
 * `connectionId`, which this Bot does not use yet, ended. `turn_on`: the computer is signed in with
 * `connectionId`, only this Bot may not use it.
 */
export const CONNECTOR_ASKS = ["reconnect", "connect", "turn_on"] as const;
export type ConnectorAsk = (typeof CONNECTOR_ASKS)[number];

export interface ConnectorDecisionPayload {
  readonly title: string;
  readonly ask: ConnectorAsk;
  /** An id of the catalog, or `mcp` for a server that the owner added. */
  readonly connectorId: string;
  /** The service in words: its name in the catalog, or the host of an added server. */
  readonly service: string;
  /** Always there but on `connect` for a service without a connection. */
  readonly connectionId?: string | undefined;
  /** The account of `connectionId`, as the service wrote it, when it is known. */
  readonly account?: string | undefined;
  /** The owner already approved this level on the Bot proposal. */
  readonly proposalLevel?: "read" | "write" | undefined;
  readonly proposalOrder?: number | undefined;
  /** Why the Bot needs it, in its own words. */
  readonly why?: string | undefined;
}

export const connectorDecisionPayloadSchema: z.ZodType<ConnectorDecisionPayload> = z.object({
  title: z.string().min(1).max(400),
  ask: z.enum(CONNECTOR_ASKS),
  connectorId: z.string().min(1).max(128),
  service: z.string().min(1).max(255),
  connectionId: z.string().min(1).max(128).optional(),
  account: z.string().min(1).max(400).optional(),
  proposalLevel: z.enum(["read", "write"]).optional(),
  proposalOrder: z.int().nonnegative().optional(),
  why: z.string().min(1).max(400).optional(),
});

/**
 * The only answer a client sends. What the card asks for is done with the calls of Connectors, and the
 * computer then settles the card by itself.
 */
export interface ConnectorDecisionAnswer {
  readonly decision: "not_now";
}

export const connectorDecisionAnswerSchema: z.ZodType<ConnectorDecisionAnswer> = z.strictObject({
  decision: z.literal("not_now"),
});

/** What a settled connector card holds. `done`: the connection works for the Bot. */
export interface SettledConnectorAnswer {
  readonly decision: "not_now" | "done";
}

export const settledConnectorAnswerSchema: z.ZodType<SettledConnectorAnswer> = z.object({
  decision: z.enum(["not_now", "done"]),
});
