import { z } from "zod";

import { EXPLAINERS_PATH } from "./contract.ts";

export interface ExplainerShare {
  entryId: string;
  workspaceId: string;
  projectId: string | null;
}

export interface SharedExplainerSummary extends ExplainerShare {
  title: string;
  version: number;
  updatedAt: number;
  authorName: string;
  formerMember?: boolean | undefined;
  thumbnail?: number | undefined;
}

export interface SharedExplainerVersion extends SharedExplainerSummary {
  html: string;
  latestVersion: number;
  sourceChanged?: number | undefined;
  ownerExplainerId?: string | undefined;
}

export const explainerShareSchema: z.ZodType<ExplainerShare> = z.object({
  entryId: z.uuid(),
  workspaceId: z.string().min(1).max(256),
  projectId: z.uuid().nullable(),
});

type ShareInput = {
  workspaceId: string | null;
  projectId: string | null;
  ifUnshared?: true | undefined;
};
export const explainerShareInputSchema: z.ZodType<ShareInput> = z.strictObject({
  workspaceId: z.string().min(1).max(256).nullable(),
  projectId: z.uuid().nullable().default(null),
  ifUnshared: z.literal(true).optional(),
});

export const sharedExplainerSummarySchema: z.ZodType<SharedExplainerSummary> = z.object({
  entryId: z.uuid(),
  workspaceId: z.string(),
  projectId: z.uuid().nullable(),
  title: z.string(),
  version: z.number().int().positive(),
  updatedAt: z.number().int().nonnegative(),
  authorName: z.string(),
  formerMember: z.boolean().optional(),
  thumbnail: z.union([z.literal(0), z.literal(1)]).optional(),
});

export const sharedExplainerListSchema: z.ZodType<{ items: SharedExplainerSummary[] }> = z.object({
  items: z.array(sharedExplainerSummarySchema),
});

export const sharedExplainerVersionSchema: z.ZodType<SharedExplainerVersion> = z.object({
  entryId: z.uuid(),
  workspaceId: z.string(),
  projectId: z.uuid().nullable(),
  title: z.string(),
  version: z.number().int().positive(),
  updatedAt: z.number().int().nonnegative(),
  authorName: z.string(),
  formerMember: z.boolean().optional(),
  html: z.string(),
  latestVersion: z.number().int().positive(),
  sourceChanged: z.number().int().nonnegative().optional(),
  ownerExplainerId: z.uuid().optional(),
});

export function explainerSharePath(id: string): string {
  return `${EXPLAINERS_PATH}/${encodeURIComponent(id)}/share`;
}

export function sharedExplainersPath(workspaceId?: string, entryId?: string): string {
  const base = `${EXPLAINERS_PATH}/shared`;
  if (!workspaceId) return base;
  const list = `${base}/${encodeURIComponent(workspaceId)}`;
  return entryId ? `${list}/${encodeURIComponent(entryId)}` : list;
}

export const EXPLAINER_SHARE_COLLECTION = "explainerShares";

export type ExplainerShareReplicaRow = {
  id: string;
  version: number;
  discussionRevision?: number | undefined;
  copyState?: "pending" | "retained" | undefined;
  projectId: string | null;
};

export const explainerShareReplicaSchema: z.ZodType<ExplainerShareReplicaRow> = z.object({
  id: z.uuid(),
  version: z.number().int().positive(),
  discussionRevision: z.number().int().positive().optional(),
  copyState: z.enum(["pending", "retained"]).optional(),
  projectId: z.uuid().nullable(),
});

export const EXPLAINER_SHARE_AUDIENCES_PATH = "/v1/explainers/sharing-audiences";
export const explainerShareAudiencesSchema: z.ZodType<{ id: string; workspaceName: string }[]> =
  z.array(z.object({ id: z.uuid(), workspaceName: z.string() }));
