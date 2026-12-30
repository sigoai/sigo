import { z } from "zod";

import { botSummarySchema, type BotSummary } from "./bot-summary-schemas.ts";
import {
  hasOwnerItems,
  outsideConversationFields,
  type OutsideConversation,
  type RoutineWindow,
} from "./bot-wire-schemas.ts";
import {
  botConversationSummarySchema,
  type BotConversationSummary,
} from "./conversation-list-schemas.ts";
import {
  botConversationItemSchema,
  botDocumentSchema,
  type BotConversationItem,
  type BotDocument,
} from "./conversation-schemas.ts";
import {
  botIdSchema,
  conversationIdSchema,
  botRuntimeTargetSchema,
  BOT_CONVERSATION_PROTOCOL_VERSION,
  type BotRuntimeTarget,
} from "./core-schemas.ts";
import { botDecisionCardViewSchema, type BotDecisionCardView } from "./tasks.ts";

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

const routineWindowSchema: z.ZodType<RoutineWindow> = z.object({
  scope: z.literal("routine"),
  id: conversationIdSchema,
  hitId: z.string().min(1).max(128),
  routineId: z.string().min(1).max(128),
  turnId: z.string().min(1).max(128),
  webhookVerified: z.boolean().nullable(),
  readSeq: z.number().int().nonnegative(),
  compactedThroughSeq: z.number().int().nonnegative(),
  items: z.array(botConversationItemSchema),
});

/** A Side conversation in a read snapshot: how the list shows it, and its latest items. */
export type SideConversationWindow = BotConversationSummary & {
  readonly scope: "side";
  readonly items: readonly BotConversationItem[];
  readonly compactedThroughSeq: number;
};

const sideConversationWindowSchema: z.ZodType<SideConversationWindow> =
  botConversationSummarySchema.and(
    z.object({
      scope: z.literal("side"),
      items: z.array(botConversationItemSchema),
      compactedThroughSeq: z.number().int().nonnegative(),
    }),
  );

export interface BotReadSnapshotPlaintext {
  /** In the order of the list: by their last message, the archived ones at the end. */
  readonly sideConversations: readonly SideConversationWindow[];
  readonly routineConversations: readonly RoutineWindow[];
  readonly outsideConversations: readonly (OutsideConversation & {
    readonly items: readonly BotConversationItem[];
    readonly compactedThroughSeq: number;
  })[];
  readonly version: typeof BOT_CONVERSATION_PROTOCOL_VERSION;
  readonly environmentId: string;
  readonly environmentName: string;
  readonly updatedAt: number;
  readonly bot: BotSummary;
  readonly items: readonly BotConversationItem[];
  readonly archivePages: readonly BotReadArchivePageRef[];
  readonly documents: readonly BotDocument[];
  readonly decisionCards: readonly BotDecisionCardView[];
}

export const botReadSnapshotPlaintextSchema: z.ZodType<BotReadSnapshotPlaintext> = z
  .object({
    sideConversations: z.array(sideConversationWindowSchema),
    routineConversations: z.array(routineWindowSchema),
    outsideConversations: z.array(
      z.object({
        ...outsideConversationFields,
        items: z.array(botConversationItemSchema),
        compactedThroughSeq: z.number().int().nonnegative(),
      }),
    ),
    version: z.literal(BOT_CONVERSATION_PROTOCOL_VERSION),
    environmentId: z.string().min(1).max(128),
    environmentName: z.string().min(1).max(128),
    updatedAt: z.number().int().nonnegative(),
    bot: botSummarySchema,
    items: z.array(botConversationItemSchema),
    archivePages: z.array(botReadArchivePageRefSchema),
    documents: z.array(botDocumentSchema),
    decisionCards: z.array(botDecisionCardViewSchema),
  })
  .refine((value) => {
    if (!hasOwnerItems(value)) return false;
    const ids = new Set([value.bot.ownerConversationId]);
    const hits = new Set<string>();
    const turns = new Map<string, string>();
    for (const window of value.routineConversations) {
      if (hits.has(window.hitId) || turns.has(window.turnId)) return false;
      hits.add(window.hitId);
      turns.set(window.turnId, window.id);
    }
    const cards = new Map(value.decisionCards.map((card) => [card.id, card.conversationId]));
    if (cards.size !== value.decisionCards.length) return false;
    const ownsTurn = (entry: BotConversationItem | BotDecisionCardView) => {
      if (!("turnId" in entry) || !entry.turnId) return true;
      const owner = turns.get(entry.turnId);
      if (owner !== undefined) return owner === entry.conversationId;
      turns.set(entry.turnId, entry.conversationId);
      return true;
    };
    for (const window of [
      ...value.routineConversations,
      ...value.outsideConversations,
      ...value.sideConversations,
    ]) {
      if (ids.has(window.id)) return false;
      ids.add(window.id);
      if (
        window.items.some(
          (item) =>
            item.botId !== value.bot.id ||
            item.conversationId !== window.id ||
            !ownsTurn(item) ||
            (item.kind === "decision_card" && cards.get(item.cardId) !== window.id),
        )
      )
        return false;
    }
    return (
      value.items.every(
        (item) =>
          ownsTurn(item) &&
          (item.kind !== "decision_card" || cards.get(item.cardId) === item.conversationId),
      ) &&
      value.decisionCards.every(
        (card) => card.botId === value.bot.id && ids.has(card.conversationId) && ownsTurn(card),
      )
    );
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
      /** The Local Tasks that agents work on. */
      readonly activeTasks: readonly { readonly id: string; readonly title: string }[];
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
      activeTasks: z.array(z.object({ id: z.string().min(1).max(128), title: z.string() })),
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
