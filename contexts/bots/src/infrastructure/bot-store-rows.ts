import type { BotToolResult, ConstraintLedgerEntry } from "@sigo/bot-tooling";
import { z } from "zod";

import {
  BOT_TURN_TERMINAL_STATUSES,
  botAgentDriverSchema,
  botConversationItemSchema,
  botAvatarToneSchema,
  botPresetIdSchema,
  botRuntimeTargetSchema,
  botStatusSchema,
  isBotUnread,
  type BotAgentDriver,
  type BotAvatar,
  type BotConversationItem,
  type BotPresetId,
  type BotReplyPart,
  type BotRuntimeTarget,
  type BotStatus,
  type BotSummary,
  type BotTurnTerminalStatus,
} from "../contract.ts";
import { parsePersistedAutonomyLevel, parsePersistedGuardrails } from "./bot-task-store.ts";

const botRowSchema = z.object({
  id: z.string(),
  environment_id: z.string(),
  name: z.string(),
  preset: botPresetIdSchema,
  avatar_seed: z.number().int(),
  avatar_tone: botAvatarToneSchema,
  responsibility: z.string(),
  runtime: botRuntimeTargetSchema,
  agent_driver: botAgentDriverSchema,
  status: botStatusSchema,
  created_at: z.number().int(),
  updated_at: z.number().int(),
  last_activity_at: z.number().int(),
  last_message_preview: z.string(),
  last_message_seq: z.number().int(),
  read_seq: z.number().int(),
  needs_you_count: z.number().int(),
  in_progress_count: z.number().int(),
  paused_at: z.number().int().nullable(),
  soul_updated_at: z.number().int(),
  soul_updated_by: z.enum(["user", "bot"]),
  memory_updated_at: z.number().int(),
  memory_updated_by: z.enum(["user", "bot"]),
  memory_note_count: z.number().int(),
  autonomy_level: z.string().optional(),
  guardrails_json: z.string().optional(),
});

const itemRowSchema = z.object({
  payload_json: z.string(),
});

const turnRowSchema = z.object({
  id: z.string(),
  bot_id: z.string(),
  operation_id: z.string(),
  kind: z.enum(["user", "system"]),
  status: z.enum(["running", ...BOT_TURN_TERMINAL_STATUSES]),
  tainted: z.number().int(),
  started_at: z.number().int(),
  finished_at: z.number().int().nullable(),
  steering_count: z.number().int(),
});

const toolResultSchema = z.object({
  text: z.string(),
  isError: z.boolean().optional(),
  tainted: z.boolean().optional(),
  details: z.record(z.string(), z.unknown()).optional(),
  control: z
    .object({
      terminate: z.boolean().optional(),
      handoff: z.string().optional(),
    })
    .optional(),
});

export function parseToolResult(raw: unknown): BotToolResult {
  const parsed = toolResultSchema.parse(raw);
  return {
    text: parsed.text,
    ...(parsed.isError !== undefined && { isError: parsed.isError }),
    ...(parsed.tainted !== undefined && { tainted: parsed.tainted }),
    ...(parsed.details !== undefined && { details: parsed.details }),
    ...(parsed.control !== undefined && {
      control: {
        ...(parsed.control.terminate !== undefined && { terminate: parsed.control.terminate }),
        ...(parsed.control.handoff !== undefined && { handoff: parsed.control.handoff }),
      },
    }),
  };
}

const idempotencyRowSchema = z.object({
  bot_id: z.string(),
  pi_tool_call_id: z.string(),
  tool_name: z.string(),
  status: z.enum(["committed", "parked", "in_flight", "uncertain"]),
  result_json: z.string().nullable(),
  task_id: z.string().nullable(),
  signal_key: z.string().nullable(),
  updated_at: z.number().int(),
});

const constraintEntrySchema: z.ZodType<ConstraintLedgerEntry> = z.object({
  id: z.string(),
  text: z.string(),
  sourceQuote: z.string(),
  recordedAt: z.number().int(),
  verified: z.literal(true),
});

const compactionMirrorRowSchema = z.object({
  bot_id: z.string(),
  compaction_epoch: z.number().int(),
  summary: z.string(),
  constraints_json: z.string(),
  compacted_through_seq: z.number().int().nullable(),
  updated_at: z.number().int(),
});

export interface BotTurnRecord {
  readonly id: string;
  readonly botId: string;
  readonly operationId: string;
  readonly kind: "user" | "system";
  readonly status: "running" | BotTurnTerminalStatus;
  readonly tainted: boolean;
  readonly startedAt: number;
  readonly finishedAt: number | null;
  readonly steeringCount: number;
}

export interface InsertBotInput {
  readonly id: string;
  readonly environmentId: string;
  readonly name: string;
  readonly preset: BotPresetId;
  readonly avatar: BotAvatar;
  readonly responsibility: string;
  readonly runtime: BotRuntimeTarget;
  readonly agentDriver: BotAgentDriver;
  readonly status: BotStatus;
  readonly now: number;
  readonly memoryNoteCount: number;
}

export type NewConversationItemInput =
  | {
      readonly kind: "user_message";
      readonly id: string;
      readonly turnId: string;
      readonly text: string;
      readonly steered?: boolean;
      readonly replyToCardId?: string;
      readonly replyToTaskNumber?: number;
      readonly replyToTitle?: string;
      readonly createdAt: number;
    }
  | {
      readonly kind: "assistant_message";
      readonly id: string;
      readonly turnId: string;
      readonly parts: readonly BotReplyPart[];
      readonly durationMs?: number;
      readonly createdAt: number;
    }
  | {
      readonly kind: "activity_summary";
      readonly id: string;
      readonly turnId: string;
      readonly label: string;
      readonly durationMs: number;
      readonly entries: Extract<BotConversationItem, { kind: "activity_summary" }>["entries"];
      readonly createdAt: number;
    }
  | {
      readonly kind: "system_notice";
      readonly id: string;
      readonly code: Extract<BotConversationItem, { kind: "system_notice" }>["code"];
      readonly text: string;
      readonly createdAt: number;
    }
  | {
      readonly kind: "decision_card";
      readonly id: string;
      readonly cardId: string;
      readonly taskId?: string;
      readonly taskNumber?: number;
      readonly createdAt: number;
    };

export function mapBotRow(raw: unknown): BotSummary {
  const row = botRowSchema.parse(raw);
  const unread = isBotUnread({ lastMessageSeq: row.last_message_seq, readSeq: row.read_seq });
  return {
    id: row.id,
    environmentId: row.environment_id,
    name: row.name,
    preset: row.preset,
    avatar: { seed: row.avatar_seed, tone: row.avatar_tone },
    responsibility: row.responsibility,
    runtime: row.runtime,
    agentDriver: row.agent_driver,
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lastActivityAt: row.last_activity_at,
    lastMessagePreview: row.last_message_preview,
    lastMessageSeq: row.last_message_seq,
    readSeq: row.read_seq,
    unread,
    needsYouCount: row.needs_you_count,
    inProgressCount: row.in_progress_count,
    pausedAt: row.paused_at,
    soulUpdatedAt: row.soul_updated_at,
    soulUpdatedBy: row.soul_updated_by,
    memoryUpdatedAt: row.memory_updated_at,
    memoryUpdatedBy: row.memory_updated_by,
    memoryNoteCount: row.memory_note_count,
    autonomyLevel: parsePersistedAutonomyLevel(row.autonomy_level),
    guardrails: parsePersistedGuardrails(row.guardrails_json ?? "[]"),
  };
}

export function mapTurnRow(raw: unknown): BotTurnRecord {
  const row = turnRowSchema.parse(raw);
  return {
    id: row.id,
    botId: row.bot_id,
    operationId: row.operation_id,
    kind: row.kind,
    status: row.status,
    tainted: row.tainted !== 0,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    steeringCount: row.steering_count,
  };
}

export interface IdempotencyRow {
  readonly bot_id: string;
  readonly pi_tool_call_id: string;
  readonly tool_name: string;
  readonly status: "committed" | "parked" | "in_flight" | "uncertain";
  readonly result_json: string | null;
  readonly task_id: string | null;
  readonly signal_key: string | null;
  readonly updated_at: number;
}

export interface CompactionMirrorRow {
  readonly bot_id: string;
  readonly compaction_epoch: number;
  readonly summary: string;
  readonly constraints_json: string;
  readonly compacted_through_seq: number | null;
  readonly updated_at: number;
}

export function parseConversationItemRow(raw: unknown): BotConversationItem {
  const row = itemRowSchema.parse(raw);
  return botConversationItemSchema.parse(JSON.parse(row.payload_json));
}

export function parseIdempotencyRow(raw: unknown): IdempotencyRow {
  return idempotencyRowSchema.parse(raw);
}

export function parseCompactionMirrorRow(raw: unknown): CompactionMirrorRow {
  return compactionMirrorRowSchema.parse(raw);
}

export function parseConstraintEntries(raw: unknown): ConstraintLedgerEntry[] {
  return z.array(constraintEntrySchema).parse(raw);
}
