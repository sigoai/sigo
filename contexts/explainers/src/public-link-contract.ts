import { z } from "zod";

export const publicLinkPath = (id: string): string => `/v1/explainers/${id}/public-link`;
export interface PublicLinkState {
  slug: string;
  version: number;
}
export interface PublicLinkSummary {
  latest: number;
  link: PublicLinkState | null;
  removedAt?: number | null | undefined;
}
export interface PublicExplainerCopy {
  version: number;
  title: string;
  publishedAt: number;
  html: string;
  byline: string | null;
}

export interface PublicLinkReview extends PublicExplainerCopy {
  token: string;
}
export interface PublicLinkStatus extends PublicLinkSummary {
  origin: string;
}

export type PublicLinkValue = PublicLinkReview | PublicLinkState | PublicLinkSummary | null;

export const publicLinkStateSchema: z.ZodType<PublicLinkState> = z.object({
  slug: z.uuid(),
  version: z.number().int().positive(),
});
export const publicLinkStatusSchema: z.ZodType<PublicLinkStatus> = z.object({
  origin: z.url(),
  latest: z.number().int().positive(),
  link: publicLinkStateSchema.nullable(),
  removedAt: z.number().int().nullish(),
});
const publicCopyShape = {
  version: z.number().int().positive(),
  title: z.string(),
  publishedAt: z.number(),
  html: z.string(),
  byline: z.string().nullable(),
};
export const publicExplainerCopySchema: z.ZodType<PublicExplainerCopy> = z.object(publicCopyShape);
export const publicLinkReviewSchema: z.ZodType<PublicLinkReview> = z.object({
  ...publicCopyShape,
  token: z.uuid(),
});

export type PublicLinkCommand =
  | { action: "review"; author: boolean }
  | { action: "approve"; version: number; token: string }
  | { action: "off" | "reset"; slug: string; version: number };

export const publicLinkCommandSchema: z.ZodType<PublicLinkCommand> = z.discriminatedUnion(
  "action",
  [
    z.strictObject({ action: z.literal("review"), author: z.boolean() }),
    z.strictObject({
      action: z.literal("approve"),
      version: z.number().int().positive(),
      token: z.uuid(),
    }),
    z.strictObject({
      action: z.enum(["off", "reset"]),
      slug: z.uuid(),
      version: z.number().int().positive(),
    }),
  ],
);
