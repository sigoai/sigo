import { z } from "zod";

import { botAvatarSchema, botIdSchema } from "./core-schemas.ts";
import type { BotDecisionCardView } from "./decision-card-schemas.ts";
import type { SettledLine } from "./review-view.ts";

const id = z.string().trim().min(1).max(128);
const label = z.string().trim().min(1).max(400);
const trigger = z.union([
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
        metric: z.enum(["behind_count", "dirty_files", "branch_changed", "ci_failed", "open_prs"]),
      }),
      operator: z.enum(["gt", "gte", "lt", "lte", "increased", "changed"]),
      threshold: z.number().optional(),
      rearmThreshold: z.number().optional(),
      pollIntervalMs: z.int().min(1000).max(86400000),
    })
    .refine(({ operator, threshold }) => operator === "changed" || threshold !== undefined),
]);

const newBotStart = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("on_message") }),
  z.strictObject({ kind: z.literal("now") }),
  z.strictObject({ kind: z.literal("routine"), trigger, label }),
]);
export type NewBotStart =
  | { readonly kind: "on_message" }
  | { readonly kind: "now" }
  | {
      readonly kind: "routine";
      readonly label: string;
      readonly trigger:
        | {
            readonly kind: "schedule";
            readonly scheduleKind: "interval";
            readonly intervalMs: number;
          }
        | {
            readonly kind: "schedule";
            readonly scheduleKind: "cron";
            readonly cron: string;
            readonly timezone: string;
          }
        | {
            readonly kind: "condition";
            readonly source: {
              readonly sourceKind: "repository";
              readonly repoPath: string;
              readonly metric:
                | "behind_count"
                | "dirty_files"
                | "branch_changed"
                | "ci_failed"
                | "open_prs";
            };
            readonly operator: "gt" | "gte" | "lt" | "lte" | "increased" | "changed";
            readonly threshold?: number | undefined;
            readonly rearmThreshold?: number | undefined;
            readonly pollIntervalMs: number;
          };
    };
export const newBotStartSchema: z.ZodType<NewBotStart> = newBotStart;

const newBotDecisionPayload = z.strictObject({
  title: label,
  botId: botIdSchema,
  name: z.string().trim().min(1).max(80),
  avatar: botAvatarSchema,
  summary: label,
  responsibility: z.string().trim().min(1).max(2000),
  start: newBotStartSchema,
  uses: z.array(
    z.strictObject({
      connectorId: id,
      service: label,
      connectionId: id.optional(),
      account: label.optional(),
      level: z.enum(["read", "write"]),
      signIn: z.boolean(),
    }),
  ),
  skills: z.array(z.strictObject({ id, name: label })),
  modelId: id.nullable(),
  computer: label,
  outsideText: z.boolean(),
});
export interface NewBotDecisionPayload {
  readonly title: string;
  readonly botId: string;
  readonly name: string;
  readonly avatar: import("./presets.ts").BotAvatar;
  readonly summary: string;
  readonly responsibility: string;
  readonly start: NewBotStart;
  readonly uses: readonly {
    readonly connectorId: string;
    readonly service: string;
    readonly connectionId?: string | undefined;
    readonly account?: string | undefined;
    readonly level: "read" | "write";
    readonly signIn: boolean;
  }[];
  readonly skills: readonly { readonly id: string; readonly name: string }[];
  readonly modelId: string | null;
  readonly computer: string;
  readonly outsideText: boolean;
}
export const newBotDecisionPayloadSchema: z.ZodType<NewBotDecisionPayload> = newBotDecisionPayload;

const decline = z.strictObject({ decision: z.literal("not_now") });
const newBotDecisionAnswer = z.discriminatedUnion("decision", [
  z.strictObject({
    decision: z.literal("create"),
    fullTextOpened: z.boolean().optional(),
    modelId: id.optional(),
  }),
  decline,
]);
export type NewBotDecisionAnswer =
  | {
      readonly decision: "create";
      readonly fullTextOpened?: boolean | undefined;
      readonly modelId?: string | undefined;
    }
  | { readonly decision: "not_now" };
export const newBotDecisionAnswerSchema: z.ZodType<NewBotDecisionAnswer> = newBotDecisionAnswer;

const settledNewBotAnswer = z.discriminatedUnion("decision", [
  z.strictObject({
    decision: z.literal("created"),
    botId: botIdSchema,
    modelId: id.nullable(),
    needsSignIn: label.optional(),
  }),
  decline,
]);
export type SettledNewBotAnswer =
  | {
      readonly decision: "created";
      readonly botId: string;
      readonly modelId: string | null;
      readonly needsSignIn?: string | undefined;
    }
  | { readonly decision: "not_now" };
export const settledNewBotAnswerSchema: z.ZodType<SettledNewBotAnswer> = settledNewBotAnswer;
export type NewBotCard = Extract<BotDecisionCardView, { kind: "new_bot" }>;

type FormatRoutine = (trigger: Extract<NewBotStart, { kind: "routine" }>["trigger"]) => string;

export function newBotStartLabel(start: NewBotStart, formatRoutine?: FormatRoutine): string {
  switch (start.kind) {
    case "on_message":
      return "When you message it";
    case "now":
      return "Now";
    case "routine":
      return formatRoutine?.(start.trigger) ?? start.label;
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
