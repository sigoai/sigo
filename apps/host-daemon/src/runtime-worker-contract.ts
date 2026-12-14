import {
  previewProxyRequestSchema,
  previewProxyResponseSchema,
} from "@sigo/cloud-environments/contract";
import { BOT_PUSH_CATEGORIES } from "@sigo/notifications/contract";
import type { BotLiveActivitySummary, BotPushAlert } from "@sigo/notifications/server";
import { z } from "zod";

const pushAlert = z.object({
  key: z.string(),
  category: z.enum(BOT_PUSH_CATEGORIES),
  environmentId: z.string(),
  botId: z.string(),
  botName: z.string(),
  cardId: z.string(),
  cardVersion: z.number(),
  taskId: z.string().optional(),
  taskNumber: z.number().optional(),
  title: z.string(),
  message: z.string(),
  tail: z.array(z.string()).optional(),
  options: z.array(z.object({ key: z.string(), label: z.string() })).optional(),
  createdAt: z.number(),
  resolved: z.boolean(),
});

const liveActivity = z.object({
  running: z.number(),
  waiting: z.number(),
  frontTitle: z.string().optional(),
  frontMessage: z.string().optional(),
  frontSince: z.number().optional(),
});

export interface RuntimeQuotaWindow {
  readonly subscriptionKey: string;
  readonly exhaustedAt?: number | undefined;
  readonly resetsAt: number | null;
  readonly probeCount: number;
}

export type RuntimeEvent =
  | { type: "push"; alerts: BotPushAlert[]; activity: BotLiveActivitySummary }
  | { type: "relay"; frame: string }
  | {
      type: "state";
      busy: boolean;
      nextWakeAt: number | null;
      exhausted: readonly RuntimeQuotaWindow[];
    };

const quotaWindow = z.object({
  subscriptionKey: z.string(),
  exhaustedAt: z.number().optional(),
  resetsAt: z.number().nullable(),
  probeCount: z.number(),
});

export const runtimeEventSchema: z.ZodType<RuntimeEvent> = z.discriminatedUnion("type", [
  z.object({ type: z.literal("push"), alerts: z.array(pushAlert), activity: liveActivity }),
  z.object({ type: z.literal("relay"), frame: z.string() }),
  z.object({
    type: z.literal("state"),
    busy: z.boolean(),
    nextWakeAt: z.number().nullable(),
    exhausted: z.array(quotaWindow),
  }),
]);

export const runtimeRequestSchema: z.ZodType<{
  actorId: string;
  actorLabel: string;
  body?: unknown;
}> = z.object({
  actorId: z.string().min(1).max(512),
  actorLabel: z.string().min(1).max(256),
  body: z.unknown().optional(),
});

export const runtimeRelayFrameSchema: z.ZodType<{ frame: string }> = z.object({
  frame: z.string(),
});
export const runtimeQuotaInputSchema: z.ZodType<{
  subscriptionKey: string;
  resetsAt: number | null;
}> = z.object({ subscriptionKey: z.string(), resetsAt: z.number().nullable() });
export const runtimePreviewHttpSchema: z.ZodType<{ url: string; method: "GET" | "HEAD" }> =
  z.object({ url: z.string().startsWith("/preview/"), method: z.enum(["GET", "HEAD"]) });
export const runtimePreviewRequestSchema: typeof previewProxyRequestSchema =
  previewProxyRequestSchema;
export const runtimePreviewReplySchema: typeof previewProxyResponseSchema =
  previewProxyResponseSchema;
export const runtimeActivateInputSchema: z.ZodType<{
  resetConditionBaselines?: boolean | undefined;
}> = z.object({
  resetConditionBaselines: z.boolean().optional(),
});

export const runtimeIdleCheckReplySchema: z.ZodType<{
  idle: boolean;
  nextWakeAt: number | null;
}> = z.object({
  idle: z.boolean(),
  nextWakeAt: z.number().nullable(),
});

export const runtimeSnapshotReplySchema: z.ZodType<{
  published: boolean;
  presenceSeq: number | null;
  botsPublished: number;
}> = z.object({
  published: z.boolean(),
  presenceSeq: z.number().nullable(),
  botsPublished: z.number(),
});

/** Default bounded drain window before a planned Host daemon upgrade restart (ADR-0067). */
export const DEFAULT_UPGRADE_DRAIN_MS: number = 5_000;

export interface RuntimeDrainResult {
  readonly drained: boolean;
  readonly timedOut: boolean;
  readonly interruptedTurns: number;
  readonly uncertainActionCount: number;
}

export const runtimeDrainInputSchema: z.ZodType<{ timeoutMs: number }> = z.object({
  timeoutMs: z.number().int().min(0).max(60_000),
});

export const runtimeDrainReplySchema: z.ZodType<RuntimeDrainResult> = z.object({
  drained: z.boolean(),
  timedOut: z.boolean(),
  interruptedTurns: z.number().int().min(0),
  uncertainActionCount: z.number().int().min(0),
});
