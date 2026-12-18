import { z } from "zod";

import { BOT_PRESET_IDS, type BotAvatar, type BotAvatarTone, type BotPresetId } from "./presets.ts";

/** Migration namespace for the `@sigo/bots` bounded context (ADR-0031). */
export const BOTS_NAMESPACE = "bots" as const;

/** Required SQLite table/index/trigger prefix for `@sigo/bots` in `bots.sqlite`. */
export const BOTS_TABLE_PREFIX = "bot_" as const;

/** Major version of the live and sealed Bot conversation formats. */
export const BOT_CONVERSATION_PROTOCOL_VERSION = 2 as const;
export const requestedBotConversationVersion: z.ZodOptional<z.ZodNumber> = z
  .number()
  .int()
  .positive()
  .optional();

export const BOT_RUNTIME_TARGETS = ["local", "cloud"] as const;
export type BotRuntimeTarget = (typeof BOT_RUNTIME_TARGETS)[number];

export const BOT_STATUSES = ["active", "paused", "quota_exhausted"] as const;
export type BotStatus = (typeof BOT_STATUSES)[number];

export const BOT_AGENT_DRIVERS = ["claude-code", "codex", "opencode"] as const;
export type BotAgentDriver = (typeof BOT_AGENT_DRIVERS)[number];

export const BOT_DOCUMENT_KINDS = ["soul", "memory"] as const;
export type BotDocumentKind = (typeof BOT_DOCUMENT_KINDS)[number];

export const BOT_ID_PATTERN: RegExp = /^[a-zA-Z0-9][a-zA-Z0-9_-]{1,63}$/;
export const botIdSchema: z.ZodString = z.string().regex(BOT_ID_PATTERN);

export const botPresetIdSchema: z.ZodType<BotPresetId> = z.enum(BOT_PRESET_IDS);
export const botRuntimeTargetSchema: z.ZodType<BotRuntimeTarget> = z.enum(BOT_RUNTIME_TARGETS);
export const botStatusSchema: z.ZodType<BotStatus> = z.enum(BOT_STATUSES);
export const botAgentDriverSchema: z.ZodType<BotAgentDriver> = z.enum(BOT_AGENT_DRIVERS);
export const botDocumentKindSchema: z.ZodType<BotDocumentKind> = z.enum(BOT_DOCUMENT_KINDS);

export const botAvatarToneSchema: z.ZodType<BotAvatarTone> = z.union([
  z.literal(1),
  z.literal(2),
  z.literal(3),
  z.literal(4),
  z.literal(5),
]);

export const botAvatarSchema: z.ZodType<BotAvatar> = z.object({
  seed: z.number().int().min(1).max(9999),
  tone: botAvatarToneSchema,
});
