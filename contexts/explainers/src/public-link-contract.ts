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

export interface PublicReviewFinding {
  id: number;
  kind:
    | "api-key"
    | "private-key"
    | "access-token"
    | "email"
    | "internal-host"
    | "local-path"
    | "person-name"
    | "hidden-text";
  location: "page" | "source" | "title" | "byline";
  blocking: boolean;
  display: string | null;
}

const publicReviewFindingSchema: z.ZodType<PublicReviewFinding> = z.object({
  id: z.number().int().positive(),
  kind: z.enum([
    "api-key",
    "private-key",
    "access-token",
    "email",
    "internal-host",
    "local-path",
    "person-name",
    "hidden-text",
  ]),
  location: z.enum(["page", "source", "title", "byline"]),
  blocking: z.boolean(),
  display: z.string().max(96).nullable(),
});

export interface PublicReviewComparison {
  version: number;
  html: string;
  added: number;
  removed: number;
  modified: number;
}

const publicReviewComparisonSchema: z.ZodType<PublicReviewComparison> = z.object({
  version: z.number().int().positive(),
  html: z.string(),
  added: z.number().int().nonnegative(),
  removed: z.number().int().nonnegative(),
  modified: z.number().int().nonnegative(),
});

export interface PublicLinkReview extends PublicExplainerCopy {
  token: string;
  blocked: boolean;
  findings: PublicReviewFinding[];
  comparison: PublicReviewComparison | null;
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
  blocked: z.boolean(),
  findings: z.array(publicReviewFindingSchema),
  comparison: publicReviewComparisonSchema.nullable(),
});

type PublicReviewRequest = { requestId: string; version: number };
const reviewRequestSchema = z.strictObject({
  requestId: z.uuid(),
  version: z.number().int().positive(),
});

export type PublicLinkCommand =
  | { action: "review"; author: boolean; request?: PublicReviewRequest | undefined }
  | { action: "approve"; version: number; token: string; request?: PublicReviewRequest | undefined }
  | { action: "off" | "reset"; slug: string; version: number };

export const publicLinkCommandSchema: z.ZodType<PublicLinkCommand> = z.discriminatedUnion(
  "action",
  [
    z.strictObject({
      action: z.literal("review"),
      author: z.boolean(),
      request: reviewRequestSchema.optional(),
    }),
    z.strictObject({
      action: z.literal("approve"),
      version: z.number().int().positive(),
      token: z.uuid(),
      request: reviewRequestSchema.optional(),
    }),
    z.strictObject({
      action: z.enum(["off", "reset"]),
      slug: z.uuid(),
      version: z.number().int().positive(),
    }),
  ],
);
