import { z } from "zod";

import {
  botTaskCriterionSchema,
  botTerminalRefSchema,
  type BotTaskCriterion,
  type BotTerminalRef,
} from "./tasks.ts";

/** Three Live Preview states defined by Decision 0050 and `BotDecisionCard.dc.html`. */
export const BOT_LIVE_PREVIEW_STATES = ["ready", "unavailable", "asleep"] as const;
export type BotLivePreviewState = (typeof BOT_LIVE_PREVIEW_STATES)[number];
export const botLivePreviewStateSchema: z.ZodType<BotLivePreviewState> =
  z.enum(BOT_LIVE_PREVIEW_STATES);

/** QA screenshot or recording attached to Delivery evidence (`Proof`). */
export interface BotProofMedia {
  readonly id: string;
  readonly kind: "screenshot" | "recording";
  readonly label: string;
  readonly mimeType: string;
  readonly durationLabel?: string | undefined;
  /** Inline data URL (`data:image/...` or `data:video/...`) for small local QA captures. */
  readonly dataUrl?: string | undefined;
  /** Authenticated same-origin path served by Host daemon when stored externally. */
  readonly assetPath?: string | undefined;
  readonly width?: number | undefined;
  readonly height?: number | undefined;
}

export const botProofMediaSchema: z.ZodType<BotProofMedia> = z.object({
  id: z.string().min(1).max(128),
  kind: z.enum(["screenshot", "recording"]),
  label: z.string().min(1).max(160),
  mimeType: z.string().min(1).max(120),
  durationLabel: z.string().max(40).optional(),
  dataUrl: z.string().max(1_500_000).optional(),
  assetPath: z.string().max(512).optional(),
  width: z.number().int().positive().max(16_384).optional(),
  height: z.number().int().positive().max(16_384).optional(),
});

/** Single file entry inside Delivery evidence read-only diff view (Decision 0038). */
export interface BotProofFileChange {
  readonly path: string;
  readonly status: "modified" | "added" | "deleted" | "renamed" | "binary" | "oversized";
  readonly add: number;
  readonly del: number;
  /** Unified diff text (`--no-ext-diff --no-textconv`), omitted for binary or oversized files. */
  readonly diff?: string | undefined;
  readonly binary?: boolean | undefined;
  readonly oversized?: boolean | undefined;
}

export const botProofFileChangeSchema: z.ZodType<BotProofFileChange> = z.object({
  path: z.string().min(1).max(512),
  status: z.enum(["modified", "added", "deleted", "renamed", "binary", "oversized"]),
  add: z.number().int().nonnegative(),
  del: z.number().int().nonnegative(),
  diff: z.string().max(200_000).optional(),
  binary: z.boolean().optional(),
  oversized: z.boolean().optional(),
});

/** Live Preview descriptor embedded in a Delivery `Proof`. */
export interface BotLivePreviewSpec {
  readonly state: BotLivePreviewState;
  readonly title?: string | undefined;
  readonly note?: string | undefined;
  /**
   * Internal loopback preview origin/URL inside the Environment (`http://127.0.0.1:<port>/...`).
   * Never exposed directly as an unauthenticated public URL; always proxied behind Host daemon's
   * short-lived trusted-device preview grant.
   */
  readonly targetUrl?: string | undefined;
  readonly environmentKind?: "local" | "cloud" | undefined;
  readonly wakeEstimateSeconds?: number | undefined;
}

export const botLivePreviewSpecSchema: z.ZodType<BotLivePreviewSpec> = z.object({
  state: botLivePreviewStateSchema,
  title: z.string().max(160).optional(),
  note: z.string().max(400).optional(),
  targetUrl: z.string().max(2048).optional(),
  environmentKind: z.enum(["local", "cloud"]).optional(),
  wakeEstimateSeconds: z.number().int().positive().max(600).optional(),
});

/** Persisted structured Delivery evidence (`Proof`) linked to a `BotTask` and `Delivery` `DecisionCard`. */
export interface BotDeliveryProof {
  readonly id: string;
  readonly botId: string;
  readonly taskId: string;
  readonly taskNumber: number;
  readonly runId?: string | undefined;
  readonly cardId?: string | undefined;
  readonly title: string;
  readonly elapsedMs: number;
  readonly elapsedLabel: string;
  readonly additions: number;
  readonly deletions: number;
  readonly summary: readonly string[];
  readonly criteria: readonly BotTaskCriterion[];
  readonly checks: readonly string[];
  readonly media: readonly BotProofMedia[];
  readonly preview: BotLivePreviewSpec;
  readonly files: readonly BotProofFileChange[];
  readonly totalFiles: number;
  readonly prUrl?: string | undefined;
  readonly prLabel?: string | undefined;
  readonly terminalRef?: BotTerminalRef | undefined;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export const botDeliveryProofSchema: z.ZodType<BotDeliveryProof> = z.object({
  id: z.string().min(1).max(128),
  botId: z.string().min(1).max(64),
  taskId: z.string().min(1).max(128),
  taskNumber: z.number().int().positive(),
  runId: z.string().min(1).max(128).optional(),
  cardId: z.string().min(1).max(128).optional(),
  title: z.string().min(1).max(200),
  elapsedMs: z.number().int().nonnegative(),
  elapsedLabel: z.string().min(1).max(80),
  additions: z.number().int().nonnegative(),
  deletions: z.number().int().nonnegative(),
  summary: z.array(z.string().min(1).max(400)).max(10),
  criteria: z.array(botTaskCriterionSchema).max(20),
  checks: z.array(z.string().min(1).max(160)).max(12),
  media: z.array(botProofMediaSchema).max(12),
  preview: botLivePreviewSpecSchema,
  files: z.array(botProofFileChangeSchema).max(200),
  totalFiles: z.number().int().nonnegative(),
  prUrl: z.string().max(2048).optional(),
  prLabel: z.string().max(120).optional(),
  terminalRef: botTerminalRefSchema.optional(),
  createdAt: z.number().int(),
  updatedAt: z.number().int(),
});

// ---- Request & Response Wire Schemas for Delivery Evidence & Live Preview ----

export interface SubmitDeliveryProofRequest {
  readonly botId: string;
  readonly taskId: string;
  readonly runId?: string | undefined;
  readonly title?: string | undefined;
  readonly elapsedMs?: number | undefined;
  readonly summary: readonly string[];
  readonly criteria?: readonly BotTaskCriterion[] | undefined;
  readonly checks?: readonly string[] | undefined;
  readonly media?: readonly BotProofMedia[] | undefined;
  readonly preview?: BotLivePreviewSpec | undefined;
  readonly files?: readonly BotProofFileChange[] | undefined;
  readonly additions?: number | undefined;
  readonly deletions?: number | undefined;
  readonly totalFiles?: number | undefined;
  readonly prUrl?: string | undefined;
  readonly prLabel?: string | undefined;
  readonly terminalRef?: BotTerminalRef | undefined;
}

export const submitDeliveryProofRequestSchema: z.ZodType<SubmitDeliveryProofRequest> = z.object({
  botId: z.string().min(1).max(64),
  taskId: z.string().min(1).max(128),
  runId: z.string().min(1).max(128).optional(),
  title: z.string().trim().min(1).max(200).optional(),
  elapsedMs: z.number().int().nonnegative().optional(),
  summary: z.array(z.string().trim().min(1).max(400)).min(1).max(10),
  criteria: z.array(botTaskCriterionSchema).max(20).optional(),
  checks: z.array(z.string().trim().min(1).max(160)).max(12).optional(),
  media: z.array(botProofMediaSchema).max(12).optional(),
  preview: botLivePreviewSpecSchema.optional(),
  files: z.array(botProofFileChangeSchema).max(200).optional(),
  additions: z.number().int().nonnegative().optional(),
  deletions: z.number().int().nonnegative().optional(),
  totalFiles: z.number().int().nonnegative().optional(),
  prUrl: z.string().max(2048).optional(),
  prLabel: z.string().max(120).optional(),
  terminalRef: botTerminalRefSchema.optional(),
});

export interface ListDeliveryProofsRequest {
  readonly botId: string;
  readonly taskId?: string | undefined;
}

export const listDeliveryProofsRequestSchema: z.ZodType<ListDeliveryProofsRequest> = z.object({
  botId: z.string().min(1).max(64),
  taskId: z.string().min(1).max(128).optional(),
});

export interface ListDeliveryProofsResponse {
  readonly proofs: readonly BotDeliveryProof[];
}

export const listDeliveryProofsResponseSchema: z.ZodType<ListDeliveryProofsResponse> = z.object({
  proofs: z.array(botDeliveryProofSchema),
});

export interface GetProofDiffRequest {
  readonly botId: string;
  readonly proofId: string;
  readonly filePath?: string | undefined;
}

export const getProofDiffRequestSchema: z.ZodType<GetProofDiffRequest> = z.object({
  botId: z.string().min(1).max(64),
  proofId: z.string().min(1).max(128),
  filePath: z.string().min(1).max(512).optional(),
});

export interface GetProofDiffResponse {
  readonly proofId: string;
  readonly taskNumber: number;
  readonly title: string;
  readonly additions: number;
  readonly deletions: number;
  readonly totalFiles: number;
  readonly files: readonly BotProofFileChange[];
}

export const getProofDiffResponseSchema: z.ZodType<GetProofDiffResponse> = z.object({
  proofId: z.string().min(1).max(128),
  taskNumber: z.number().int().positive(),
  title: z.string().min(1).max(200),
  additions: z.number().int().nonnegative(),
  deletions: z.number().int().nonnegative(),
  totalFiles: z.number().int().nonnegative(),
  files: z.array(botProofFileChangeSchema),
});

export interface OpenLivePreviewRequest {
  readonly botId: string;
  readonly proofId: string;
  /** When true, wakes a hibernated (`asleep`) preview before issuing the one-time grant. */
  readonly wake?: boolean | undefined;
}

export const openLivePreviewRequestSchema: z.ZodType<OpenLivePreviewRequest> = z.object({
  botId: z.string().min(1).max(64),
  proofId: z.string().min(1).max(128),
  wake: z.boolean().optional(),
});

export type OpenLivePreviewResponse =
  | {
      readonly ok: true;
      readonly proofId: string;
      readonly title: string;
      readonly state: "ready";
      readonly grantToken: string;
      /** Same-origin Host daemon redemption path (`/preview/redeem?grant=...`). */
      readonly redeemPath: string;
      readonly previewOrigin?: string | undefined;
      readonly expiresAt: number;
    }
  | {
      readonly ok: false;
      readonly reason:
        | "not_found"
        | "not_previewable"
        | "asleep"
        | "invalid_target"
        | "wake_failed";
      readonly note?: string | undefined;
    };

export const openLivePreviewResponseSchema: z.ZodType<OpenLivePreviewResponse> =
  z.discriminatedUnion("ok", [
    z.object({
      ok: z.literal(true),
      proofId: z.string().min(1).max(128),
      title: z.string().min(1).max(200),
      state: z.literal("ready"),
      grantToken: z.string().min(16).max(512),
      redeemPath: z.string().min(1).max(1024),
      previewOrigin: z.string().url().max(256).optional(),
      expiresAt: z.number().int(),
    }),
    z.object({
      ok: z.literal(false),
      reason: z.enum(["not_found", "not_previewable", "asleep", "invalid_target", "wake_failed"]),
      note: z.string().max(400).optional(),
    }),
  ]);

// ---- Pure Formatting & Validation Helpers ----

/** Format task delivery elapsed duration (e.g., `"42s elapsed"`, `"18m elapsed"`, `"1h 12m elapsed"`). */
export function formatDeliveryElapsed(durationMs: number): string {
  const safeMs = Math.max(0, Math.round(durationMs));
  const seconds = Math.max(1, Math.round(safeMs / 1000));
  if (seconds < 60) return `${seconds}s elapsed`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m elapsed`;
  const hours = Math.floor(minutes / 60);
  const remMinutes = minutes % 60;
  return remMinutes > 0 ? `${hours}h ${remMinutes}m elapsed` : `${hours}h elapsed`;
}

/** Format QA media counts for the right-hand Bot home `Materials` tab (e.g. `"QA screenshots (2), recording (1)"`). */
export function formatDeliveryMaterialsSummary(proof: Pick<BotDeliveryProof, "media">): string {
  const shots = proof.media.filter((item) => item.kind === "screenshot").length;
  const recordings = proof.media.filter((item) => item.kind === "recording").length;
  const parts: string[] = [];
  if (shots > 0) parts.push(`QA ${shots === 1 ? "screenshot" : "screenshots"} (${shots})`);
  if (recordings > 0) {
    parts.push(`${recordings === 1 ? "recording" : "recordings"} (${recordings})`);
  }
  return parts.join(", ");
}

/** Validate that a Live Preview upstream target is a safe local loopback HTTP endpoint. */
export function isLoopbackPreviewUrl(rawUrl: string): boolean {
  const parsed = URL.parse(rawUrl);
  if (!parsed) return false;
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
  if (parsed.username || parsed.password) return false;
  return (
    parsed.hostname === "127.0.0.1" ||
    parsed.hostname === "localhost" ||
    parsed.hostname === "[::1]"
  );
}
