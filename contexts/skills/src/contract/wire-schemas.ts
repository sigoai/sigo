import { z } from "zod";

import {
  MAX_SKILL_FILE_BYTES,
  MAX_SKILL_REFERENCE_FILES,
  skillSlugSchema,
} from "./base-schemas.ts";
import type { SkillReferenceFile } from "./official-skills.ts";
import {
  cascadeRevocationPreviewSchema,
  cascadeRevocationResultSchema,
  skillBundleSchema,
  skillCatalogSnapshotSchema,
  skillDetailSchema,
  skillReferenceFileSchema,
  skillSummarySchema,
  skillVersionRecordSchema,
  type CascadeRevocationPreview,
  type CascadeRevocationResult,
  type SkillBundle,
  type SkillCatalogSnapshot,
  type SkillDetail,
  type SkillSummary,
  type SkillVersionRecord,
} from "./record-schemas.ts";

// ---- Request & Response Wire Schemas ----

export interface ListSkillsRequest {
  readonly botId?: string | undefined;
  readonly checkoutRoot?: string | undefined;
}

export const listSkillsRequestSchema: z.ZodType<ListSkillsRequest> = z.object({
  botId: z.string().min(1).max(64).optional(),
  checkoutRoot: z.string().min(1).max(4096).optional(),
});

export interface ListSkillsResponse {
  readonly skills: readonly SkillSummary[];
  readonly catalog: SkillCatalogSnapshot;
}

export const listSkillsResponseSchema: z.ZodType<ListSkillsResponse> = z.object({
  skills: z.array(skillSummarySchema),
  catalog: skillCatalogSnapshotSchema,
});

export interface GetSkillRequest {
  readonly slugOrId: string;
  readonly botId?: string | undefined;
  readonly checkoutRoot?: string | undefined;
}

export const getSkillRequestSchema: z.ZodType<GetSkillRequest> = z.object({
  slugOrId: z.string().trim().min(1).max(128),
  botId: z.string().min(1).max(64).optional(),
  checkoutRoot: z.string().min(1).max(4096).optional(),
});

export interface GetSkillResponse {
  readonly skill: SkillDetail;
}

export const getSkillResponseSchema: z.ZodType<GetSkillResponse> = z.object({
  skill: skillDetailSchema,
});

export interface SaveSkillRequest {
  readonly slug: string;
  readonly name: string;
  readonly description: string;
  readonly body: string;
  readonly references?: readonly SkillReferenceFile[] | undefined;
  readonly userAuthoredDescription?: boolean | undefined;
  readonly botId?: string | undefined;
}

export const saveSkillRequestSchema: z.ZodType<SaveSkillRequest> = z.object({
  slug: skillSlugSchema,
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().min(1).max(500),
  body: z.string().max(MAX_SKILL_FILE_BYTES),
  references: z.array(skillReferenceFileSchema).max(MAX_SKILL_REFERENCE_FILES).optional(),
  userAuthoredDescription: z.boolean().optional(),
  botId: z.string().min(1).max(64).optional(),
});

export interface SaveSkillResponse {
  readonly skill: SkillDetail;
  readonly version: SkillVersionRecord;
}

export const saveSkillResponseSchema: z.ZodType<SaveSkillResponse> = z.object({
  skill: skillDetailSchema,
  version: skillVersionRecordSchema,
});

export interface DeleteSkillRequest {
  readonly skillId: string;
}

export const deleteSkillRequestSchema: z.ZodType<DeleteSkillRequest> = z.object({
  skillId: z.string().min(1).max(128),
});

export interface DeleteSkillResponse {
  readonly deleted: boolean;
  readonly skillId: string;
}

export const deleteSkillResponseSchema: z.ZodType<DeleteSkillResponse> = z.object({
  deleted: z.boolean(),
  skillId: z.string().min(1).max(128),
});

export interface ToggleSkillRequest {
  readonly skillRef: string;
  readonly enabled: boolean;
  readonly botId?: string | undefined;
}

export const toggleSkillRequestSchema: z.ZodType<ToggleSkillRequest> = z.object({
  skillRef: z.string().trim().min(1).max(128),
  enabled: z.boolean(),
  botId: z.string().min(1).max(64).optional(),
});

export interface ToggleSkillResponse {
  readonly skill: SkillSummary;
}

export const toggleSkillResponseSchema: z.ZodType<ToggleSkillResponse> = z.object({
  skill: skillSummarySchema,
});

export interface ForkOfficialSkillRequest {
  readonly officialSlug: string;
  readonly newSlug?: string | undefined;
  readonly name?: string | undefined;
  readonly botId?: string | undefined;
}

export const forkOfficialSkillRequestSchema: z.ZodType<ForkOfficialSkillRequest> = z.object({
  officialSlug: skillSlugSchema,
  newSlug: skillSlugSchema.optional(),
  name: z.string().trim().min(1).max(120).optional(),
  botId: z.string().min(1).max(64).optional(),
});

export interface ForkOfficialSkillResponse {
  readonly skill: SkillDetail;
  readonly version: SkillVersionRecord;
}

export const forkOfficialSkillResponseSchema: z.ZodType<ForkOfficialSkillResponse> = z.object({
  skill: skillDetailSchema,
  version: skillVersionRecordSchema,
});

export interface ImportSkillRequest {
  readonly slug?: string | undefined;
  readonly name?: string | undefined;
  readonly description?: string | undefined;
  readonly skillMarkdown?: string | undefined;
  readonly references?: readonly SkillReferenceFile[] | undefined;
  readonly directoryPath?: string | undefined;
  readonly sourceLabel?: string | undefined;
  readonly userAuthoredDescription?: boolean | undefined;
  readonly botId?: string | undefined;
}

export const importSkillRequestSchema: z.ZodType<ImportSkillRequest> = z.object({
  slug: skillSlugSchema.optional(),
  name: z.string().trim().min(1).max(120).optional(),
  description: z.string().trim().min(1).max(500).optional(),
  skillMarkdown: z.string().min(1).max(MAX_SKILL_FILE_BYTES).optional(),
  references: z.array(skillReferenceFileSchema).max(MAX_SKILL_REFERENCE_FILES).optional(),
  directoryPath: z.string().trim().min(1).max(4096).optional(),
  sourceLabel: z.string().trim().min(1).max(160).optional(),
  userAuthoredDescription: z.boolean().optional(),
  botId: z.string().min(1).max(64).optional(),
});

export interface ImportSkillResponse {
  readonly skill: SkillDetail;
  readonly version: SkillVersionRecord;
}

export const importSkillResponseSchema: z.ZodType<ImportSkillResponse> = z.object({
  skill: skillDetailSchema,
  version: skillVersionRecordSchema,
});

export interface ExportSkillRequest {
  readonly slugOrId: string;
  readonly targetDirectory?: string | undefined;
}

export const exportSkillRequestSchema: z.ZodType<ExportSkillRequest> = z.object({
  slugOrId: z.string().trim().min(1).max(128),
  targetDirectory: z.string().trim().min(1).max(4096).optional(),
});

export interface ExportSkillResponse {
  readonly bundle: SkillBundle;
  readonly exportedPath?: string | undefined;
}

export const exportSkillResponseSchema: z.ZodType<ExportSkillResponse> = z.object({
  bundle: skillBundleSchema,
  exportedPath: z.string().max(4096).optional(),
});

export interface PreviewRevocationRequest {
  readonly skillId: string;
  readonly versionId?: string | undefined;
}

export const previewRevocationRequestSchema: z.ZodType<PreviewRevocationRequest> = z.object({
  skillId: z.string().min(1).max(128),
  versionId: z.string().min(1).max(128).optional(),
});

export interface PreviewRevocationResponse {
  readonly preview: CascadeRevocationPreview;
}

export const previewRevocationResponseSchema: z.ZodType<PreviewRevocationResponse> = z.object({
  preview: cascadeRevocationPreviewSchema,
});

export interface ExecuteRevocationRequest {
  readonly skillId: string;
  readonly versionId?: string | undefined;
  readonly reason?: string | undefined;
}

export const executeRevocationRequestSchema: z.ZodType<ExecuteRevocationRequest> = z.object({
  skillId: z.string().min(1).max(128),
  versionId: z.string().min(1).max(128).optional(),
  reason: z.string().trim().min(1).max(400).optional(),
});

export interface ExecuteRevocationResponse {
  readonly result: CascadeRevocationResult;
}

export const executeRevocationResponseSchema: z.ZodType<ExecuteRevocationResponse> = z.object({
  result: cascadeRevocationResultSchema,
});

export interface ListSkillVersionsRequest {
  readonly skillId: string;
}

export const listSkillVersionsRequestSchema: z.ZodType<ListSkillVersionsRequest> = z.object({
  skillId: z.string().min(1).max(128),
});

export interface ListSkillVersionsResponse {
  readonly versions: readonly SkillVersionRecord[];
}

export const listSkillVersionsResponseSchema: z.ZodType<ListSkillVersionsResponse> = z.object({
  versions: z.array(skillVersionRecordSchema),
});

export interface DiscoverCheckoutSkillsRequest {
  readonly checkoutRoot: string;
}

export const discoverCheckoutSkillsRequestSchema: z.ZodType<DiscoverCheckoutSkillsRequest> =
  z.object({
    checkoutRoot: z.string().trim().min(1).max(4096),
  });

export interface DiscoverCheckoutSkillsResponse {
  readonly checkoutRoot: string;
  readonly skills: readonly SkillSummary[];
}

export const discoverCheckoutSkillsResponseSchema: z.ZodType<DiscoverCheckoutSkillsResponse> =
  z.object({
    checkoutRoot: z.string().min(1).max(4096),
    skills: z.array(skillSummarySchema),
  });

export interface GetSkillCatalogRequest {
  readonly botId?: string | undefined;
  readonly checkoutRoot?: string | undefined;
  readonly maxTokens?: number | undefined;
}

export const getSkillCatalogRequestSchema: z.ZodType<GetSkillCatalogRequest> = z.object({
  botId: z.string().min(1).max(64).optional(),
  checkoutRoot: z.string().min(1).max(4096).optional(),
  maxTokens: z.number().int().min(128).max(8000).optional(),
});

export interface GetSkillCatalogResponse {
  readonly catalog: SkillCatalogSnapshot;
}

export const getSkillCatalogResponseSchema: z.ZodType<GetSkillCatalogResponse> = z.object({
  catalog: skillCatalogSnapshotSchema,
});

/** Filter available skills matching a `/` slash prefix typed in the chat composer. */
export function filterSlashSkills(
  skills: readonly SkillSummary[],
  query: string,
): readonly SkillSummary[] {
  const normalized = query.trim().toLowerCase();
  const eligible = skills.filter((skill) => skill.enabledForBot && skill.enabled);
  if (!normalized) return eligible;
  return eligible.filter(
    (skill) =>
      skill.slug.toLowerCase().includes(normalized) ||
      skill.name.toLowerCase().includes(normalized) ||
      skill.description.toLowerCase().includes(normalized),
  );
}
