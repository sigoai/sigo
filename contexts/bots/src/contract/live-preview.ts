import { z } from "zod";

/** Whether what came with a result can be opened (decision 0050). `asleep`: opening it wakes its computer. */
export type LivePreviewState = "ready" | "unavailable" | "asleep";

export interface OpenLivePreviewRequest {
  readonly botId: string;
  /** The Attempt that delivered the result. */
  readonly attemptId: string;
  /** When true, wakes a hibernated (`asleep`) preview before issuing the one-time grant. */
  readonly wake?: boolean | undefined;
}

export const openLivePreviewRequestSchema: z.ZodType<OpenLivePreviewRequest> = z.object({
  botId: z.string().min(1).max(64),
  attemptId: z.string().min(1).max(128),
  wake: z.boolean().optional(),
});

export type OpenLivePreviewResponse =
  | {
      readonly ok: true;
      readonly attemptId: string;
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
      attemptId: z.string().min(1).max(128),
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
