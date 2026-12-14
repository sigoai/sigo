import { z } from "zod";

import { botSummarySchema, type BotSummary } from "./bot-summary-schemas.ts";
import {
  botConversationItemSchema,
  botDocumentSchema,
  type BotConversationItem,
  type BotDocument,
} from "./conversation-schemas.ts";
import {
  botIdSchema,
  botRuntimeTargetSchema,
  BOT_CONVERSATION_PROTOCOL_VERSION,
  type BotRuntimeTarget,
} from "./core-schemas.ts";
import { botDeliveryProofSchema, type BotDeliveryProof } from "./delivery.ts";
import {
  botDecisionCardViewSchema,
  botDelegatedAnswerSchema,
  botTaskSchema,
  type BotDecisionCardView,
  type BotDelegatedAnswer,
  type BotTask,
} from "./tasks.ts";

// ---- Zero-Wake Snapshots & Bot Migration Wire Schemas (SIGO-379) ----

export interface BotSnapshotKeyResponse {
  readonly environmentId: string;
  readonly keyId: string;
  readonly keyBase64Url: string;
}

export const botSnapshotKeyResponseSchema: z.ZodType<BotSnapshotKeyResponse> = z.object({
  environmentId: z.string().min(1).max(128),
  keyId: z.string().min(1).max(128),
  keyBase64Url: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
});

export interface BotPresenceSnapshotPlaintext {
  readonly version: 1;
  readonly environmentId: string;
  readonly environmentName: string;
  readonly updatedAt: number;
  readonly bots: readonly BotSummary[];
}

export const botPresenceSnapshotPlaintextSchema: z.ZodType<BotPresenceSnapshotPlaintext> = z.object(
  {
    version: z.literal(1),
    environmentId: z.string().min(1).max(128),
    environmentName: z.string().min(1).max(128),
    updatedAt: z.number().int().nonnegative(),
    bots: z.array(botSummarySchema),
  },
);

export interface BotReadArchivePageRef {
  readonly pageId: string;
  readonly fromSeq: number;
  readonly toSeq: number;
  readonly itemCount: number;
  readonly contentHash: string;
}

export const botReadArchivePageRefSchema: z.ZodType<BotReadArchivePageRef> = z.object({
  pageId: z.string().regex(/^[A-Za-z0-9._-]{1,64}$/),
  fromSeq: z.number().int().positive(),
  toSeq: z.number().int().positive(),
  itemCount: z.number().int().positive(),
  contentHash: z.string().regex(/^[0-9a-f]{64}$/),
});

// Migration bundles have a separate contract from the Bot conversation protocol.
const legacyAssistantMessageSchema = z
  .strictObject({
    kind: z.literal("assistant_message"),
    id: z.string().min(1).max(128),
    botId: botIdSchema,
    seq: z.number().int().positive(),
    turnId: z.string().min(1).max(128),
    text: z.string(),
    durationMs: z.number().int().nonnegative().optional(),
    createdAt: z.number().int(),
  })
  .transform(({ text, ...item }): BotConversationItem => ({
    ...item,
    parts: [{ id: "reply", kind: "text", text }],
  }));

const botMigrationConversationItemSchema = z.union([
  botConversationItemSchema,
  legacyAssistantMessageSchema,
]);

export interface BotReadArchivePagePlaintext {
  readonly version: typeof BOT_CONVERSATION_PROTOCOL_VERSION;
  readonly environmentId: string;
  readonly botId: string;
  readonly pageId: string;
  readonly fromSeq: number;
  readonly toSeq: number;
  readonly items: readonly BotConversationItem[];
}

export const botReadArchivePagePlaintextSchema: z.ZodType<BotReadArchivePagePlaintext> = z.object({
  version: z.literal(BOT_CONVERSATION_PROTOCOL_VERSION),
  environmentId: z.string().min(1).max(128),
  botId: botIdSchema,
  pageId: z.string().regex(/^[A-Za-z0-9._-]{1,64}$/),
  fromSeq: z.number().int().positive(),
  toSeq: z.number().int().positive(),
  items: z.array(botConversationItemSchema),
});

export interface BotReadSnapshotPlaintext {
  readonly version: typeof BOT_CONVERSATION_PROTOCOL_VERSION;
  readonly environmentId: string;
  readonly environmentName: string;
  readonly updatedAt: number;
  readonly bot: BotSummary;
  readonly items: readonly BotConversationItem[];
  readonly archivePages: readonly BotReadArchivePageRef[];
  readonly documents: readonly BotDocument[];
  readonly tasks: readonly BotTask[];
  readonly decisionCards: readonly BotDecisionCardView[];
  readonly delegatedAnswers: readonly BotDelegatedAnswer[];
  readonly proofs: readonly BotDeliveryProof[];
}

export const botReadSnapshotPlaintextSchema: z.ZodType<BotReadSnapshotPlaintext> = z.object({
  version: z.literal(BOT_CONVERSATION_PROTOCOL_VERSION),
  environmentId: z.string().min(1).max(128),
  environmentName: z.string().min(1).max(128),
  updatedAt: z.number().int().nonnegative(),
  bot: botSummarySchema,
  items: z.array(botConversationItemSchema),
  archivePages: z.array(botReadArchivePageRefSchema),
  documents: z.array(botDocumentSchema),
  tasks: z.array(botTaskSchema),
  decisionCards: z.array(botDecisionCardViewSchema),
  delegatedAnswers: z.array(botDelegatedAnswerSchema),
  proofs: z.array(botDeliveryProofSchema),
});

export interface PublishBotSnapshotsResponse {
  readonly published: boolean;
  readonly presenceSeq: number | null;
  readonly botsPublished: number;
}

export const publishBotSnapshotsResponseSchema: z.ZodType<PublishBotSnapshotsResponse> = z.object({
  published: z.boolean(),
  presenceSeq: z.number().int().positive().nullable(),
  botsPublished: z.number().int().nonnegative(),
});

/** Core `@sigo/bots` data included inside an E2E-encrypted `BotMigrationBundle`. */
export interface BotCoreMigrationData {
  readonly bot: BotSummary;
  readonly nextTaskNumber: number;
  readonly soul: string;
  readonly memory: string;
  readonly items: readonly BotConversationItem[];
  readonly tasks: readonly BotTask[];
  readonly decisionCards: readonly BotDecisionCardView[];
  readonly delegatedAnswers: readonly BotDelegatedAnswer[];
  readonly proofs: readonly BotDeliveryProof[];
}

export const botCoreMigrationDataSchema: z.ZodType<BotCoreMigrationData> = z.object({
  bot: botSummarySchema,
  nextTaskNumber: z.number().int().positive(),
  soul: z.string().max(256_000),
  memory: z.string().max(256_000),
  items: z.array(botMigrationConversationItemSchema),
  tasks: z.array(botTaskSchema),
  decisionCards: z.array(botDecisionCardViewSchema),
  delegatedAnswers: z.array(botDelegatedAnswerSchema),
  proofs: z.array(botDeliveryProofSchema),
});

export interface RepointWebhookRouteTarget {
  readonly routeId: string;
  readonly routineId: string;
  readonly botId: string;
  readonly targetEnvironmentId: string;
  readonly targetIngressPublicKey: string;
}

export const repointWebhookRouteTargetSchema: z.ZodType<RepointWebhookRouteTarget> = z.object({
  routeId: z.string().min(1).max(128),
  routineId: z.string().min(1).max(128),
  botId: botIdSchema,
  targetEnvironmentId: z.string().min(1).max(128),
  targetIngressPublicKey: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
});

export interface ExportBotMigrationRequest {
  readonly botId: string;
  readonly targetEnvironmentId: string;
  readonly targetRuntime: BotRuntimeTarget;
  readonly activeTaskMode?: "wait" | "interrupt" | undefined;
  readonly checkOnly?: boolean | undefined;
  readonly migrationId?: string | undefined;
  readonly encryptionKeyBase64Url?: string | undefined;
}

export const exportBotMigrationRequestSchema: z.ZodType<ExportBotMigrationRequest> = z.object({
  botId: botIdSchema,
  targetEnvironmentId: z.string().min(1).max(128),
  targetRuntime: botRuntimeTargetSchema,
  activeTaskMode: z.enum(["wait", "interrupt"]).optional(),
  checkOnly: z.boolean().optional(),
  migrationId: z
    .string()
    .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)
    .optional(),
  encryptionKeyBase64Url: z
    .string()
    .regex(/^[A-Za-z0-9_-]{43}$/)
    .optional(),
});

export type ExportBotMigrationResponse =
  | {
      readonly status: "active_tasks_running";
      readonly activeTasks: readonly BotTask[];
      readonly pendingAcceptanceCount: number;
    }
  | {
      readonly status: "ready";
      readonly migrationId: string;
      readonly botId: string;
      readonly sourceEnvironmentId: string;
      readonly sourceEnvironmentName: string;
      readonly ciphertext: string;
      readonly contentHash: string;
      readonly keyBase64Url: string;
      readonly interruptedTaskIds: readonly string[];
      readonly pendingAcceptancePreservedCount: number;
    };

export const exportBotMigrationResponseSchema: z.ZodType<ExportBotMigrationResponse> =
  z.discriminatedUnion("status", [
    z.object({
      status: z.literal("active_tasks_running"),
      activeTasks: z.array(botTaskSchema),
      pendingAcceptanceCount: z.number().int().nonnegative(),
    }),
    z.object({
      status: z.literal("ready"),
      migrationId: z.string().min(1).max(128),
      botId: botIdSchema,
      sourceEnvironmentId: z.string().min(1).max(128),
      sourceEnvironmentName: z.string().min(1).max(128),
      ciphertext: z.string().min(16),
      contentHash: z.string().regex(/^[0-9a-f]{64}$/),
      keyBase64Url: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
      interruptedTaskIds: z.array(z.string()),
      pendingAcceptancePreservedCount: z.number().int().nonnegative(),
    }),
  ]);

export interface ImportBotMigrationRequest {
  readonly migrationId: string;
  readonly botId: string;
  readonly sourceEnvironmentId: string;
  readonly targetRuntime: BotRuntimeTarget;
  readonly ciphertext: string;
  readonly contentHash: string;
  readonly keyBase64Url: string;
}

export const importBotMigrationRequestSchema: z.ZodType<ImportBotMigrationRequest> = z.object({
  migrationId: z.string().min(1).max(128),
  botId: botIdSchema,
  sourceEnvironmentId: z.string().min(1).max(128),
  targetRuntime: botRuntimeTargetSchema,
  ciphertext: z.string().min(16),
  contentHash: z.string().regex(/^[0-9a-f]{64}$/),
  keyBase64Url: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
});

export interface ImportBotMigrationResponse {
  readonly bot: BotSummary;
  readonly webhookRoutesToRepoint: readonly RepointWebhookRouteTarget[];
  readonly importedSkillsCount: number;
  readonly importedRoutinesCount: number;
  readonly importedTasksCount: number;
}

export const importBotMigrationResponseSchema: z.ZodType<ImportBotMigrationResponse> = z.object({
  bot: botSummarySchema,
  webhookRoutesToRepoint: z.array(repointWebhookRouteTargetSchema),
  importedSkillsCount: z.number().int().nonnegative(),
  importedRoutinesCount: z.number().int().nonnegative(),
  importedTasksCount: z.number().int().nonnegative(),
});
