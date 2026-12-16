import { z } from "zod";

export const EXPLAINER_MENTIONS_PATH = "/v1/explainers/mentions";

export interface ExplainerMention {
  id: string;
  entryId: string | null;
  title: string;
  authorName: string;
  formerMember?: boolean | undefined;
  version: number;
  thumbnail?: number | undefined;
  canShare: boolean;
  audience: string;
}

export const explainerMentionSchema: z.ZodType<ExplainerMention> = z.object({
  id: z.uuid(),
  entryId: z.uuid().nullable(),
  title: z.string(),
  authorName: z.string(),
  formerMember: z.boolean().optional(),
  version: z.number().int().positive(),
  thumbnail: z.union([z.literal(0), z.literal(1)]).optional(),
  canShare: z.boolean(),
  audience: z.string(),
});

export const explainerMentionListSchema: z.ZodType<{ items: ExplainerMention[] }> = z.object({
  items: z.array(explainerMentionSchema),
});

export function explainerMentionsPath(workspaceId: string, id?: string): string {
  const base = `${EXPLAINER_MENTIONS_PATH}/${encodeURIComponent(workspaceId)}`;
  return id ? `${base}/${encodeURIComponent(id)}` : base;
}
