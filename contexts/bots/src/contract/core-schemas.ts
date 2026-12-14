import { z } from "zod";

import { BOT_PRESET_IDS, type BotAvatar, type BotAvatarTone, type BotPresetId } from "./presets.ts";

/** Migration namespace for the `@sigo/bots` bounded context (ADR-0031). */
export const BOTS_NAMESPACE = "bots" as const;

/** Required SQLite table/index/trigger prefix for `@sigo/bots` in `bots.sqlite`. */
export const BOTS_TABLE_PREFIX = "bot_" as const;

/** Major version of the live and sealed Bot conversation formats. */
export const BOT_CONVERSATION_PROTOCOL_VERSION = 2 as const;
export const BOT_CONVERSATION_VERSION_MISMATCH = "bot_conversation_version_mismatch";
export const requestedBotConversationVersion: z.ZodOptional<z.ZodNumber> = z
  .number()
  .int()
  .positive()
  .optional();

/** Host daemon HTTP API paths for the Bots vertical slice (POST-only per ADR-0014). */
export const BOT_API_PATHS: {
  readonly list: "/api/bots";
  readonly create: "/api/bots/create";
  readonly get: "/api/bots/get";
  readonly message: "/api/bots/message";
  readonly stop: "/api/bots/stop";
  readonly stream: "/api/bots/stream";
  readonly markRead: "/api/bots/mark-read";
  readonly update: "/api/bots/update";
  readonly getDocument: "/api/bots/documents/get";
  readonly saveDocument: "/api/bots/documents/save";
  readonly delete: "/api/bots/delete";
  readonly listTasks: "/api/bots/tasks";
  readonly createTask: "/api/bots/tasks/create";
  readonly updateTask: "/api/bots/tasks/update";
  readonly answerDecision: "/api/bots/decisions/answer";
  readonly replyDecision: "/api/bots/decisions/reply";
  readonly correctDelegated: "/api/bots/delegated/correct";
  readonly updatePolicy: "/api/bots/policy/update";
  readonly inbox: "/api/bots/inbox";
  readonly submitDelivery: "/api/bots/delivery/submit";
  readonly listProofs: "/api/bots/proofs";
  readonly getProofDiff: "/api/bots/proofs/diff";
  readonly openPreview: "/api/bots/preview/open";
  readonly wakePreview: "/api/bots/preview/wake";
  readonly snapshotKey: "/api/bots/snapshot-key";
  readonly publishSnapshots: "/api/bots/snapshots/publish";
  readonly exportMigration: "/api/bots/migration/export";
  readonly importMigration: "/api/bots/migration/import";
} = {
  list: "/api/bots",
  create: "/api/bots/create",
  get: "/api/bots/get",
  message: "/api/bots/message",
  stop: "/api/bots/stop",
  stream: "/api/bots/stream",
  markRead: "/api/bots/mark-read",
  update: "/api/bots/update",
  getDocument: "/api/bots/documents/get",
  saveDocument: "/api/bots/documents/save",
  delete: "/api/bots/delete",
  listTasks: "/api/bots/tasks",
  createTask: "/api/bots/tasks/create",
  updateTask: "/api/bots/tasks/update",
  answerDecision: "/api/bots/decisions/answer",
  replyDecision: "/api/bots/decisions/reply",
  correctDelegated: "/api/bots/delegated/correct",
  updatePolicy: "/api/bots/policy/update",
  inbox: "/api/bots/inbox",
  submitDelivery: "/api/bots/delivery/submit",
  listProofs: "/api/bots/proofs",
  getProofDiff: "/api/bots/proofs/diff",
  openPreview: "/api/bots/preview/open",
  wakePreview: "/api/bots/preview/wake",
  snapshotKey: "/api/bots/snapshot-key",
  publishSnapshots: "/api/bots/snapshots/publish",
  exportMigration: "/api/bots/migration/export",
  importMigration: "/api/bots/migration/import",
};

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
