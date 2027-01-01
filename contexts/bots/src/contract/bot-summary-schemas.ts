import { z } from "zod";

import {
  botAgentDriverSchema,
  botAvatarSchema,
  botIdSchema,
  conversationIdSchema,
  botPresetIdSchema,
  botRuntimeTargetSchema,
  botStatusSchema,
  type BotAgentDriver,
  type BotRuntimeTarget,
  type BotStatus,
} from "./core-schemas.ts";
import { type BotAvatar, type BotPresetId } from "./presets.ts";
import {
  botAutonomyLevelSchema,
  botGuardrailRuleSchema,
  type BotAutonomyLevel,
  type BotGuardrailRule,
} from "./tasks.ts";

/** Summary row rendered in the sidebar Bots list and header capsule. */
export interface BotSummary {
  readonly id: string;
  readonly ownerConversationId: string;
  readonly ownerConversationScope: "main";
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
  ownerConversationId: conversationIdSchema,
  // Encrypted snapshots written before scopes contain only the Main owner conversation.
  ownerConversationScope: z.literal("main").default("main"),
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
  autonomyLevel: botAutonomyLevelSchema,
  guardrails: z.array(botGuardrailRuleSchema),
});

/** Individual entry inside a collapsed `"Worked for ..."` activity summary line. */
export type BotActivityEntry =
  | {
      readonly kind: "memory_receipt";
      readonly id: string;
      /** What the note said. Absent for a new one. */
      readonly before?: string | undefined;
      /** What the note says now. Absent when it is gone. */
      readonly after?: string | undefined;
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
  /** Only in activity from before Local Tasks. */
  | {
      readonly kind: "delegated_answer";
      readonly id: string;
      readonly question: string;
      readonly answer: string;
      readonly corrected?: boolean | undefined;
      readonly correctionText?: string | undefined;
      readonly createdAt: number;
    }
  /** Only in activity from before Local Tasks. */
  | {
      readonly kind: "task_event";
      readonly id: string;
      readonly summary: string;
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

/** The computer cuts longer words at 2000 characters, each at most two UTF-16 units. */
const MAX_RECEIPT_CHARS = 4000;

export const botActivityEntrySchema: z.ZodType<BotActivityEntry> = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("memory_receipt"),
    id: z.string().min(1).max(128),
    before: z.string().min(1).max(MAX_RECEIPT_CHARS).optional(),
    after: z.string().min(1).max(MAX_RECEIPT_CHARS).optional(),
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
    question: z.string().min(1).max(2000),
    answer: z.string().min(1).max(2000),
    corrected: z.boolean().optional(),
    correctionText: z.string().max(2000).optional(),
    createdAt: z.number().int(),
  }),
  z.object({
    kind: z.literal("task_event"),
    id: z.string().min(1).max(128),
    summary: z.string().min(1).max(400),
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
        step: z.ZodOptional<z.ZodString>;
        since: z.ZodOptional<z.ZodNumber>;
      }>,
      z.ZodObject<{
        kind: z.ZodLiteral<"seen">;
        id: z.ZodString;
        messageIds: z.ZodReadonly<z.ZodArray<z.ZodString>>;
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
      /** What the Bot does now, in the words of the computer. Only with `tool`. */
      step: z.string().min(1).max(200).optional(),
      /** Since when it does this, on the clock of the computer. */
      since: z.number().int().optional(),
    }),
    /** The messages that the model took into the turn since it wrote last. */
    z.object({
      kind: z.literal("seen"),
      id: botReplyPartIdSchema,
      messageIds: z.array(z.string().min(1).max(128)).readonly(),
    }),
  ])
  .readonly();

export type BotReplyPart = z.infer<typeof botReplyPartSchema>;

export interface BotNow {
  readonly words: string;
  readonly since: number | undefined;
}

/** What the line about now says. Nothing while an answer is written, because its text stands there. */
export function botNow(parts: readonly BotReplyPart[]): BotNow | undefined {
  const status = parts.find((part) => part.kind === "status");
  if (!status || status.status === "writing") return;
  return { words: status.step ?? "Thinking", since: status.since };
}

/** The time beside the line about now, such as `8s` or `1m 20s`. None before the fifth second. */
export function botStepTime(ms: number): string | undefined {
  const seconds = Math.floor(ms / 1000);
  if (seconds < 5) return;
  const minutes = Math.floor(seconds / 60);
  if (minutes === 0) return `${seconds}s`;
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

export function botReplyText(parts: readonly BotReplyPart[]): string {
  return parts.flatMap((part) => (part.kind === "text" ? [part.text] : [])).join("\n");
}
