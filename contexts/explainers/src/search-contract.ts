import { z } from "zod";

export const EXPLAINER_SEARCH_PATH = "/v1/explainers/search";

export const explainerSearchInputSchema: z.ZodType<{ q: string }, { q: string }> = z.object({
  q: z.string().trim().min(1).max(240),
});

export interface ExplainerSearchHit {
  id: string;
  workspaceId?: string | undefined;
  thumbnail?: number | undefined;
  version: number;
  title: string;
  updatedAt: number;
  matchedIn: "title" | "body";
  match: string;
  before: string;
  after: string;
}

const searchHitSchema: z.ZodType<ExplainerSearchHit, ExplainerSearchHit> = z.object({
  id: z.uuid(),
  workspaceId: z.string().min(1).max(256).optional(),
  thumbnail: z.union([z.literal(0), z.literal(1)]).optional(),
  version: z.number().int().positive(),
  title: z.string(),
  updatedAt: z.number().int().nonnegative(),
  matchedIn: z.enum(["title", "body"]),
  match: z.string().max(240),
  before: z.string().max(120),
  after: z.string().max(120),
});

export interface ExplainerSearchResult {
  hits: ExplainerSearchHit[];
}
export const explainerSearchResultSchema: z.ZodType<ExplainerSearchResult, ExplainerSearchResult> =
  z.object({ hits: z.array(searchHitSchema).max(30) });

export const explainerThumbnailWidths = ["desktop", "phone"] as const;
export type ExplainerThumbnailWidth = (typeof explainerThumbnailWidths)[number];

export interface ExplainerThumbnailInput {
  id: string;
  version: number;
  width: ExplainerThumbnailWidth;
}
export const explainerThumbnailInputSchema: z.ZodType<
  ExplainerThumbnailInput,
  { id: string; version: unknown; width?: ExplainerThumbnailWidth | undefined }
> = z.object({
  id: z.uuid(),
  version: z.coerce.number().int().positive(),
  width: z.enum(explainerThumbnailWidths).default("desktop"),
});

export interface ExplainerThumbnail {
  png: string;
}
export const explainerThumbnailSchema: z.ZodType<ExplainerThumbnail, ExplainerThumbnail> = z.object(
  { png: z.base64().max(699_052) },
);

export interface ExplainerPublishReceipt {
  id: string;
  version: number;
  thumbnail?: number | undefined;
  warning?: "PHONE_HORIZONTAL_OVERFLOW" | undefined;
}
export const explainerPublishReceiptSchema: z.ZodType<
  ExplainerPublishReceipt,
  ExplainerPublishReceipt
> = z.object({
  id: z.uuid(),
  version: z.number().int().positive(),
  thumbnail: z.union([z.literal(0), z.literal(1)]).optional(),
  warning: z.literal("PHONE_HORIZONTAL_OVERFLOW").optional(),
});
