import { z } from "zod";

import { botAvatarSchema, botIdSchema } from "./core-schemas.ts";
import type { BotDecisionCardView } from "./decision-card-schemas.ts";
import type { SettledLine } from "./review-view.ts";

const id = z.string().trim().min(1).max(128);
const label = z.string().trim().min(1).max(400);
type Strict<Shape extends z.ZodRawShape> = z.ZodObject<Shape, z.core.$strict>;
type Schedule = { kind: z.ZodLiteral<"schedule"> };
const metrics = ["behind_count", "dirty_files", "branch_changed", "ci_failed", "open_prs"] as const;
const operators = ["gt", "gte", "lt", "lte", "increased", "changed"] as const;
type Choice<Options extends readonly string[]> = z.ZodEnum<{ [K in Options[number]]: K }>;
type Condition = Strict<{
  kind: z.ZodLiteral<"condition">;
  source: Strict<{
    sourceKind: z.ZodLiteral<"repository">;
    repoPath: z.ZodString;
    metric: Choice<typeof metrics>;
  }>;
  operator: Choice<typeof operators>;
  threshold: z.ZodOptional<z.ZodNumber>;
  rearmThreshold: z.ZodOptional<z.ZodNumber>;
  pollIntervalMs: z.ZodInt;
}>;
type Trigger = z.ZodUnion<
  [
    Strict<Schedule & { scheduleKind: z.ZodLiteral<"interval">; intervalMs: z.ZodInt }>,
    Strict<
      Schedule & { scheduleKind: z.ZodLiteral<"cron">; cron: z.ZodString; timezone: z.ZodString }
    >,
    Condition,
  ]
>;
const trigger: Trigger = z.union([
  z.strictObject({
    kind: z.literal("schedule"),
    scheduleKind: z.literal("interval"),
    intervalMs: z.int().min(300000).max(2592000000),
  }),
  z.strictObject({
    kind: z.literal("schedule"),
    scheduleKind: z.literal("cron"),
    cron: z.string().min(9).max(120),
    timezone: z.string().min(1).max(64),
  }),
  z
    .strictObject({
      kind: z.literal("condition"),
      source: z.strictObject({
        sourceKind: z.literal("repository"),
        repoPath: z.string().min(1).max(4096),
        metric: z.enum(metrics),
      }),
      operator: z.enum(operators),
      threshold: z.number().optional(),
      rearmThreshold: z.number().optional(),
      pollIntervalMs: z.int().min(1000).max(86400000),
    })
    .refine(({ operator, threshold }) => operator === "changed" || threshold !== undefined),
]);

export const newBotStartSchema: z.ZodDiscriminatedUnion<
  [
    Strict<{ kind: z.ZodLiteral<"on_message"> }>,
    Strict<{ kind: z.ZodLiteral<"now"> }>,
    Strict<{ kind: z.ZodLiteral<"routine">; trigger: Trigger; label: z.ZodString }>,
  ],
  "kind"
> = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("on_message") }),
  z.strictObject({ kind: z.literal("now") }),
  z.strictObject({ kind: z.literal("routine"), trigger, label }),
]);
export type NewBotStart = z.infer<typeof newBotStartSchema>;

type Grant = Strict<{
  connectorId: z.ZodString;
  service: z.ZodString;
  connectionId: z.ZodOptional<z.ZodString>;
  account: z.ZodOptional<z.ZodString>;
  level: Choice<["read", "write"]>;
  signIn: z.ZodBoolean;
}>;
export const newBotDecisionPayloadSchema: z.ZodReadonly<
  Strict<{
    title: z.ZodString;
    botId: z.ZodString;
    name: z.ZodString;
    avatar: typeof botAvatarSchema;
    summary: z.ZodString;
    responsibility: z.ZodString;
    start: typeof newBotStartSchema;
    uses: z.ZodReadonly<z.ZodArray<Grant>>;
    skills: z.ZodReadonly<z.ZodArray<Strict<{ id: z.ZodString; name: z.ZodString }>>>;
    modelId: z.ZodNullable<z.ZodString>;
    computer: z.ZodString;
    outsideText: z.ZodBoolean;
  }>
> = z
  .strictObject({
    title: label,
    botId: botIdSchema,
    name: z.string().trim().min(1).max(80),
    avatar: botAvatarSchema,
    summary: label,
    responsibility: z.string().trim().min(1).max(2000),
    start: newBotStartSchema,
    uses: z
      .array(
        z.strictObject({
          connectorId: id,
          service: label,
          connectionId: id.optional(),
          account: label.optional(),
          level: z.enum(["read", "write"]),
          signIn: z.boolean(),
        }),
      )
      .readonly(),
    skills: z.array(z.strictObject({ id, name: label })).readonly(),
    modelId: id.nullable(),
    computer: label,
    outsideText: z.boolean(),
  })
  .readonly();
export type NewBotDecisionPayload = z.infer<typeof newBotDecisionPayloadSchema>;

const decline: Strict<{ decision: z.ZodLiteral<"not_now"> }> = z.strictObject({
  decision: z.literal("not_now"),
});
export const newBotDecisionAnswerSchema: z.ZodDiscriminatedUnion<
  [
    Strict<{
      decision: z.ZodLiteral<"create">;
      fullTextOpened: z.ZodOptional<z.ZodBoolean>;
      modelId: z.ZodOptional<z.ZodString>;
    }>,
    typeof decline,
  ],
  "decision"
> = z.discriminatedUnion("decision", [
  z.strictObject({
    decision: z.literal("create"),
    fullTextOpened: z.boolean().optional(),
    modelId: id.optional(),
  }),
  decline,
]);
export type NewBotDecisionAnswer = z.infer<typeof newBotDecisionAnswerSchema>;

export const settledNewBotAnswerSchema: z.ZodDiscriminatedUnion<
  [
    Strict<{
      decision: z.ZodLiteral<"created">;
      botId: z.ZodString;
      modelId: z.ZodNullable<z.ZodString>;
      needsSignIn: z.ZodOptional<z.ZodString>;
    }>,
    typeof decline,
  ],
  "decision"
> = z.discriminatedUnion("decision", [
  z.strictObject({
    decision: z.literal("created"),
    botId: botIdSchema,
    modelId: id.nullable(),
    needsSignIn: label.optional(),
  }),
  decline,
]);
export type SettledNewBotAnswer = z.infer<typeof settledNewBotAnswerSchema>;

export type NewBotCard = Extract<BotDecisionCardView, { kind: "new_bot" }>;

type FormatRoutine = (trigger: Extract<NewBotStart, { kind: "routine" }>["trigger"]) => string;

function intervalLabel(ms: number): string {
  if (ms % 3600000 === 0) return ms === 3600000 ? "Every hour" : `Every ${ms / 3600000} hours`;
  if (ms % 60000 === 0) return ms === 60000 ? "Every minute" : `Every ${ms / 60000} minutes`;
  return ms === 1000 ? "Every second" : `Every ${ms / 1000} seconds`;
}

export function newBotStartLabel(start: NewBotStart, formatRoutine?: FormatRoutine): string {
  switch (start.kind) {
    case "on_message":
      return "When you message it";
    case "now":
      return "Now";
    case "routine": {
      const { trigger } = start;
      if (trigger.kind === "schedule") {
        if (trigger.scheduleKind === "interval" && trigger.intervalMs % 1000 !== 0)
          return intervalLabel(trigger.intervalMs);
        return formatRoutine?.(trigger) ?? start.label;
      }
      const { source, operator, threshold, rearmThreshold, pollIntervalMs } = trigger;
      const metric = source.metric.replaceAll("_", " ");
      const condition =
        operator === "changed"
          ? `${metric} changes`
          : operator === "increased"
            ? `${metric} increases by at least ${threshold}`
            : `${metric} ${{ gt: ">", gte: ">=", lt: "<", lte: "<=" }[operator]} ${threshold}`;
      const rearm =
        rearmThreshold === undefined || operator === "changed"
          ? ""
          : ` · Rearms at ${operator === "lt" || operator === "lte" ? ">=" : "<="} ${rearmThreshold}${operator === "increased" ? " above baseline" : ""}`;
      return `${condition} · ${source.repoPath} · ${intervalLabel(pollIntervalMs)}${rearm}`;
    }
  }
}

export function newBotLine(
  card: NewBotCard,
  currentDeviceLabel: string,
  formatRoutine?: FormatRoutine,
): SettledLine | undefined {
  const { name, start } = card.payload;
  if (card.status === "pending") return undefined;
  if (card.status === "superseded") return { result: `Changed the proposal of ${name}`, note: "" };
  if (card.status === "expired")
    return { result: `Proposal for ${name} expired`, note: card.staleReason ?? "" };
  if (card.answer?.decision !== "created") return { result: `Did not create ${name}`, note: "" };
  const by = card.answeredBy?.trim();
  const elsewhere =
    by && by !== "You" && by.toLowerCase() !== currentDeviceLabel.trim().toLowerCase();
  const note = card.answer.needsSignIn
    ? `Needs you to sign in to ${card.answer.needsSignIn}`
    : elsewhere
      ? `on ${by}`
      : start.kind === "on_message"
        ? "Starts when you message it"
        : start.kind === "now"
          ? "Starts now"
          : `Starts ${newBotStartLabel(start, formatRoutine)}`;
  return { result: `Created ${name}`, note };
}
