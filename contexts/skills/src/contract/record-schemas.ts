import { z } from "zod";

import {
  isSafeRelativeReferencePath,
  MAX_SKILL_FILE_BYTES,
  MAX_SKILL_REFERENCE_FILES,
  skillCreatorSchema,
  skillSlugSchema,
  skillSourceKindSchema,
  skillTrustStatusSchema,
  type SkillCreator,
  type SkillSourceKind,
  type SkillTrustStatus,
} from "./base-schemas.ts";
import type { SkillReferenceFile } from "./official-skills.ts";

export const skillReferenceFileSchema: z.ZodType<SkillReferenceFile> = z.object({
  path: z
    .string()
    .trim()
    .min(1)
    .max(240)
    .refine(isSafeRelativeReferencePath, "Reference path must be a safe relative text file."),
  content: z.string().max(MAX_SKILL_FILE_BYTES),
  sha256: z.string().min(1).max(128).optional(),
});

/** Immutable SkillVersion record with content hash and untrusted taint lineage. */
export interface SkillVersionRecord {
  readonly id: string;
  readonly skillId: string;
  readonly versionNumber: number;
  readonly contentSha256: string;
  readonly name: string;
  readonly description: string;
  readonly userAuthoredDescription: boolean;
  readonly skillMarkdown: string;
  readonly references: readonly SkillReferenceFile[];
  readonly sourceKind: SkillSourceKind;
  readonly tainted: boolean;
  readonly taintSource?: string | undefined;
  readonly originTurnId?: string | undefined;
  readonly parentVersionId?: string | undefined;
  readonly derivedFromSkillId?: string | undefined;
  readonly derivedFromVersionId?: string | undefined;
  readonly createdBy: SkillCreator;
  readonly createdAt: number;
  readonly revokedAt?: number | undefined;
  readonly revocationId?: string | undefined;
}

export const skillVersionRecordSchema: z.ZodType<SkillVersionRecord> = z.object({
  id: z.string().min(1).max(128),
  skillId: z.string().min(1).max(128),
  versionNumber: z.number().int().positive(),
  contentSha256: z.string().min(1).max(128),
  name: z.string().min(1).max(120),
  description: z.string().min(1).max(500),
  userAuthoredDescription: z.boolean(),
  skillMarkdown: z.string().max(MAX_SKILL_FILE_BYTES),
  references: z.array(skillReferenceFileSchema).max(MAX_SKILL_REFERENCE_FILES),
  sourceKind: skillSourceKindSchema,
  tainted: z.boolean(),
  taintSource: z.string().max(240).optional(),
  originTurnId: z.string().max(128).optional(),
  parentVersionId: z.string().max(128).optional(),
  derivedFromSkillId: z.string().max(128).optional(),
  derivedFromVersionId: z.string().max(128).optional(),
  createdBy: skillCreatorSchema,
  createdAt: z.number().int(),
  revokedAt: z.number().int().optional(),
  revocationId: z.string().max(128).optional(),
});

/** Summary of a Skill (Official, User, Imported, Tainted-turn, or read-only Checkout). */
export interface SkillSummary {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
  readonly description: string;
  readonly userAuthoredDescription: boolean;
  readonly sourceKind: SkillSourceKind;
  readonly trustStatus: SkillTrustStatus;
  readonly tainted: boolean;
  readonly taintSource?: string | undefined;
  readonly officialVersion?: string | undefined;
  readonly forkedFromOfficialSlug?: string | undefined;
  readonly enabled: boolean;
  readonly enabledForBot: boolean;
  readonly inCatalog: boolean;
  readonly activeVersionId?: string | undefined;
  readonly activeVersionNumber: number;
  readonly versionCount: number;
  readonly referenceCount: number;
  readonly readOnly: boolean;
  readonly checkoutPath?: string | undefined;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export const skillSummarySchema: z.ZodType<SkillSummary> = z.object({
  id: z.string().min(1).max(128),
  slug: skillSlugSchema,
  name: z.string().min(1).max(120),
  description: z.string().min(1).max(500),
  userAuthoredDescription: z.boolean(),
  sourceKind: skillSourceKindSchema,
  trustStatus: skillTrustStatusSchema,
  tainted: z.boolean(),
  taintSource: z.string().max(240).optional(),
  officialVersion: z.string().max(32).optional(),
  forkedFromOfficialSlug: z.string().max(64).optional(),
  enabled: z.boolean(),
  enabledForBot: z.boolean(),
  inCatalog: z.boolean(),
  activeVersionId: z.string().max(128).optional(),
  activeVersionNumber: z.number().int().nonnegative(),
  versionCount: z.number().int().nonnegative(),
  referenceCount: z.number().int().nonnegative(),
  readOnly: z.boolean(),
  checkoutPath: z.string().max(4096).optional(),
  createdAt: z.number().int(),
  updatedAt: z.number().int(),
});

/** Full inspectable Skill detail including active SKILL.md, references, and version history. */
export interface SkillDetail extends SkillSummary {
  readonly skillMarkdown: string;
  readonly references: readonly SkillReferenceFile[];
  readonly versions: readonly SkillVersionRecord[];
}

export const skillDetailSchema: z.ZodType<SkillDetail> = z.object({
  id: z.string().min(1).max(128),
  slug: skillSlugSchema,
  name: z.string().min(1).max(120),
  description: z.string().min(1).max(500),
  userAuthoredDescription: z.boolean(),
  sourceKind: skillSourceKindSchema,
  trustStatus: skillTrustStatusSchema,
  tainted: z.boolean(),
  taintSource: z.string().max(240).optional(),
  officialVersion: z.string().max(32).optional(),
  forkedFromOfficialSlug: z.string().max(64).optional(),
  enabled: z.boolean(),
  enabledForBot: z.boolean(),
  inCatalog: z.boolean(),
  activeVersionId: z.string().max(128).optional(),
  activeVersionNumber: z.number().int().nonnegative(),
  versionCount: z.number().int().nonnegative(),
  referenceCount: z.number().int().nonnegative(),
  readOnly: z.boolean(),
  checkoutPath: z.string().max(4096).optional(),
  createdAt: z.number().int(),
  updatedAt: z.number().int(),
  skillMarkdown: z.string().max(MAX_SKILL_FILE_BYTES),
  references: z.array(skillReferenceFileSchema).max(MAX_SKILL_REFERENCE_FILES),
  versions: z.array(skillVersionRecordSchema),
});

/** Compact entry projected into a Bot prompt's bounded SkillCatalog (and SIGO-377 RoutineView). */
export interface SkillCatalogEntry {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
  readonly description: string;
  readonly sourceKind: SkillSourceKind;
  readonly tainted: boolean;
  readonly readOnly: boolean;
}

export const skillCatalogEntrySchema: z.ZodType<SkillCatalogEntry> = z.object({
  id: z.string().min(1).max(128),
  slug: skillSlugSchema,
  name: z.string().min(1).max(120),
  description: z.string().min(1).max(500),
  sourceKind: skillSourceKindSchema,
  tainted: z.boolean(),
  readOnly: z.boolean(),
});

/** Bounded SkillCatalog prompt snapshot projected into Bot system prompts. */
export interface SkillCatalogSnapshot {
  readonly entries: readonly SkillCatalogEntry[];
  readonly excludedTaintedCount: number;
  readonly truncatedCount: number;
  readonly estimatedTokens: number;
  readonly maxTokens: number;
  readonly promptText: string;
}

export const skillCatalogSnapshotSchema: z.ZodType<SkillCatalogSnapshot> = z.object({
  entries: z.array(skillCatalogEntrySchema),
  excludedTaintedCount: z.number().int().nonnegative(),
  truncatedCount: z.number().int().nonnegative(),
  estimatedTokens: z.number().int().nonnegative(),
  maxTokens: z.number().int().positive(),
  promptText: z.string(),
});

/** Portable standard SKILL.md bundle for import/export and SIGO-379 BotMigrationBundle. */
export interface SkillBundle {
  readonly formatVersion: 1;
  readonly slug: string;
  readonly name: string;
  readonly description: string;
  readonly skillMarkdown: string;
  readonly references: readonly SkillReferenceFile[];
  readonly sourceKind?: SkillSourceKind | undefined;
  readonly tainted?: boolean | undefined;
  readonly taintSource?: string | undefined;
  readonly userAuthoredDescription?: boolean | undefined;
  readonly forkedFromOfficialSlug?: string | undefined;
}

export const skillBundleSchema: z.ZodType<SkillBundle> = z.object({
  formatVersion: z.literal(1),
  slug: skillSlugSchema,
  name: z.string().min(1).max(120),
  description: z.string().min(1).max(500),
  skillMarkdown: z.string().max(MAX_SKILL_FILE_BYTES),
  references: z.array(skillReferenceFileSchema).max(MAX_SKILL_REFERENCE_FILES),
  sourceKind: skillSourceKindSchema.optional(),
  tainted: z.boolean().optional(),
  taintSource: z.string().max(240).optional(),
  userAuthoredDescription: z.boolean().optional(),
  forkedFromOfficialSlug: z.string().max(64).optional(),
});

/** Single skill affected by a cascade revocation over a tainted skill lineage. */
export interface AffectedRevocationSkill {
  readonly skillId: string;
  readonly slug: string;
  readonly name: string;
  readonly currentVersionId: string;
  readonly currentVersionNumber: number;
  readonly action: "revert" | "disable";
  readonly revertToVersionId?: string | undefined;
  readonly revertToVersionNumber?: number | undefined;
  readonly depth: number;
  readonly taintSource?: string | undefined;
}

export const affectedRevocationSkillSchema: z.ZodType<AffectedRevocationSkill> = z.object({
  skillId: z.string().min(1).max(128),
  slug: skillSlugSchema,
  name: z.string().min(1).max(120),
  currentVersionId: z.string().min(1).max(128),
  currentVersionNumber: z.number().int().positive(),
  action: z.enum(["revert", "disable"]),
  revertToVersionId: z.string().min(1).max(128).optional(),
  revertToVersionNumber: z.number().int().positive().optional(),
  depth: z.number().int().nonnegative(),
  taintSource: z.string().max(240).optional(),
});

/** Preview computed before executing single-transaction cascade revocation. */
export interface CascadeRevocationPreview {
  readonly rootSkillId: string;
  readonly rootSlug: string;
  readonly rootVersionId?: string | undefined;
  readonly affectedSkills: readonly AffectedRevocationSkill[];
  readonly totalAffected: number;
}

export const cascadeRevocationPreviewSchema: z.ZodType<CascadeRevocationPreview> = z.object({
  rootSkillId: z.string().min(1).max(128),
  rootSlug: skillSlugSchema,
  rootVersionId: z.string().min(1).max(128).optional(),
  affectedSkills: z.array(affectedRevocationSkillSchema),
  totalAffected: z.number().int().nonnegative(),
});

/** Result returned after committing cascade revocation in a single `bots.sqlite` transaction. */
export interface CascadeRevocationResult {
  readonly revocationId: string;
  readonly rootSkillId: string;
  readonly rootSlug: string;
  readonly revertedCount: number;
  readonly disabledCount: number;
  readonly affectedSkills: readonly AffectedRevocationSkill[];
  readonly executedAt: number;
}

export const cascadeRevocationResultSchema: z.ZodType<CascadeRevocationResult> = z.object({
  revocationId: z.string().min(1).max(128),
  rootSkillId: z.string().min(1).max(128),
  rootSlug: skillSlugSchema,
  revertedCount: z.number().int().nonnegative(),
  disabledCount: z.number().int().nonnegative(),
  affectedSkills: z.array(affectedRevocationSkillSchema),
  executedAt: z.number().int(),
});
