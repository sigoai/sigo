import { z } from "zod";

import {
  botAgentDriverSchema,
  botAvatarSchema,
  botIdSchema,
  botPresetIdSchema,
  botRuntimeTargetSchema,
  botStatusSchema,
  type BotAgentDriver,
  type BotRuntimeTarget,
  type BotStatus,
} from "./core-schemas.ts";
import { type BotAvatar, type BotPresetId } from "./presets.ts";
import {
  storedBotAutonomyLevelSchema,
  botGuardrailRuleSchema,
  botTerminalRefSchema,
  type BotAutonomyLevel,
  type BotGuardrailRule,
  type BotTerminalRef,
} from "./tasks.ts";

/** Summary row rendered in the sidebar Bots list and header capsule. */
export interface BotSummary {
  readonly id: string;
  readonly environmentId: string;
  readonly name: string;
  readonly preset: BotPresetId;
  readonly avatar: BotAvatar;
  readonly responsibility: string;
  readonly runtime: BotRuntimeTarget;
  readonly agentDriver: BotAgentDriver;
  readonly status: BotStatus;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly lastActivityAt: number;
  readonly lastMessagePreview: string;
  readonly lastMessageSeq: number;
  readonly readSeq: number;
  readonly unread: boolean;
  readonly needsYouCount: number;
  readonly inProgressCount: number;
  readonly pausedAt: number | null;
  readonly soulUpdatedAt: number;
  readonly soulUpdatedBy: "user" | "bot";
  readonly memoryUpdatedAt: number;
  readonly memoryUpdatedBy: "user" | "bot";
  readonly memoryNoteCount: number;
  readonly autonomyLevel: BotAutonomyLevel;
  readonly guardrails: readonly BotGuardrailRule[];
}

export const botSummarySchema: z.ZodType<BotSummary> = z.object({
  id: botIdSchema,
  environmentId: z.string().min(1).max(128),
  name: z.string().min(1).max(80),
  preset: botPresetIdSchema,
  avatar: botAvatarSchema,
  responsibility: z.string().max(2000),
  runtime: botRuntimeTargetSchema,
  agentDriver: botAgentDriverSchema,
  status: botStatusSchema,
  createdAt: z.number().int(),
  updatedAt: z.number().int(),
  lastActivityAt: z.number().int(),
  lastMessagePreview: z.string().max(400),
  lastMessageSeq: z.number().int().nonnegative(),
  readSeq: z.number().int().nonnegative(),
  unread: z.boolean(),
  needsYouCount: z.number().int().nonnegative(),
  inProgressCount: z.number().int().nonnegative(),
  pausedAt: z.number().int().nullable(),
  soulUpdatedAt: z.number().int(),
  soulUpdatedBy: z.enum(["user", "bot"]),
  memoryUpdatedAt: z.number().int(),
  memoryUpdatedBy: z.enum(["user", "bot"]),
  memoryNoteCount: z.number().int().nonnegative(),
  autonomyLevel: storedBotAutonomyLevelSchema,
  guardrails: z.array(botGuardrailRuleSchema),
});

/** Individual entry inside a collapsed `"Worked for ..."` activity summary line. */
export type BotActivityEntry =
  | {
      readonly kind: "memory_receipt";
      readonly id: string;
      readonly summary: string;
      readonly addedLine: string;
      readonly createdAt: number;
    }
  | {
      readonly kind: "tool_activity";
      readonly id: string;
      readonly toolName: string;
      readonly summary: string;
      readonly createdAt: number;
    }
  | {
      readonly kind: "turn_steered";
      readonly id: string;
      readonly summary: string;
      readonly createdAt: number;
    }
  | {
      readonly kind: "delegated_answer";
      readonly id: string;
      readonly delegatedAnswerId: string;
      readonly taskId: string;
      readonly taskNumber: number;
      readonly question: string;
      readonly answer: string;
      readonly policyReason: string;
      readonly corrected?: boolean | undefined;
      readonly correctionText?: string | undefined;
      readonly createdAt: number;
    }
  | {
      readonly kind: "task_event";
      readonly id: string;
      readonly taskId: string;
      readonly taskNumber: number;
      readonly summary: string;
      readonly terminalRef?: BotTerminalRef | undefined;
      readonly createdAt: number;
    }
  | {
      readonly kind: "skill_receipt";
      readonly id: string;
      readonly summary: string;
      readonly skillSlug: string;
      readonly versionNumber: number;
      readonly tainted: boolean;
      readonly createdAt: number;
    }
  | {
      readonly kind: "migration_receipt";
      readonly id: string;
      readonly summary: string;
      readonly sourceEnvironmentName: string;
      readonly targetEnvironmentName: string;
      readonly createdAt: number;
    };

export const botActivityEntrySchema: z.ZodType<BotActivityEntry> = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("memory_receipt"),
    id: z.string().min(1).max(128),
    summary: z.string().min(1).max(400),
    addedLine: z.string().min(1).max(2000),
    createdAt: z.number().int(),
  }),
  z.object({
    kind: z.literal("tool_activity"),
    id: z.string().min(1).max(128),
    toolName: z.string().min(1).max(128),
    summary: z.string().min(1).max(400),
    createdAt: z.number().int(),
  }),
  z.object({
    kind: z.literal("turn_steered"),
    id: z.string().min(1).max(128),
    summary: z.string().min(1).max(400),
    createdAt: z.number().int(),
  }),
  z.object({
    kind: z.literal("delegated_answer"),
    id: z.string().min(1).max(128),
    delegatedAnswerId: z.string().min(1).max(128),
    taskId: z.string().min(1).max(128),
    taskNumber: z.number().int().positive(),
    question: z.string().min(1).max(2000),
    answer: z.string().min(1).max(2000),
    policyReason: z.string().min(1).max(400),
    corrected: z.boolean().optional(),
    correctionText: z.string().max(2000).optional(),
    createdAt: z.number().int(),
  }),
  z.object({
    kind: z.literal("task_event"),
    id: z.string().min(1).max(128),
    taskId: z.string().min(1).max(128),
    taskNumber: z.number().int().positive(),
    summary: z.string().min(1).max(400),
    terminalRef: botTerminalRefSchema.optional(),
    createdAt: z.number().int(),
  }),
  z.object({
    kind: z.literal("skill_receipt"),
    id: z.string().min(1).max(128),
    summary: z.string().min(1).max(400),
    skillSlug: z.string().min(1).max(64),
    versionNumber: z.number().int().positive(),
    tainted: z.boolean(),
    createdAt: z.number().int(),
  }),
  z.object({
    kind: z.literal("migration_receipt"),
    id: z.string().min(1).max(128),
    summary: z.string().min(1).max(400),
    sourceEnvironmentName: z.string().min(1).max(120),
    targetEnvironmentName: z.string().min(1).max(120),
    createdAt: z.number().int(),
  }),
]);

export const botReplyPartIdSchema: z.ZodString = z.string().min(1).max(128);

export const botReplyPartSchema: z.ZodReadonly<
  z.ZodDiscriminatedUnion<
    [
      z.ZodObject<{ kind: z.ZodLiteral<"text">; id: z.ZodString; text: z.ZodString }>,
      z.ZodObject<{
        kind: z.ZodLiteral<"activity">;
        id: z.ZodString;
        entries: z.ZodReadonly<z.ZodArray<typeof botActivityEntrySchema>>;
      }>,
      z.ZodObject<{
        kind: z.ZodLiteral<"status">;
        id: z.ZodString;
        status: z.ZodEnum<{ thinking: "thinking"; writing: "writing"; tool: "tool" }>;
        toolName: z.ZodOptional<z.ZodString>;
      }>,
    ],
    "kind"
  >
> = z
  .discriminatedUnion("kind", [
    z.object({
      kind: z.literal("text"),
      id: botReplyPartIdSchema,
      text: z.string(),
    }),
    z.object({
      kind: z.literal("activity"),
      id: botReplyPartIdSchema,
      entries: z.array(botActivityEntrySchema).readonly(),
    }),
    z.object({
      kind: z.literal("status"),
      id: botReplyPartIdSchema,
      status: z.enum(["thinking", "writing", "tool"]),
      toolName: z.string().min(1).max(128).optional(),
    }),
  ])
  .readonly();

export type BotReplyPart = z.infer<typeof botReplyPartSchema>;

export function botReplyText(parts: readonly BotReplyPart[]): string {
  return parts.flatMap((part) => (part.kind === "text" ? [part.text] : [])).join("\n");
}
