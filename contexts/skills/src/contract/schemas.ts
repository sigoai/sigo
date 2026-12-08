import { z } from "zod";

import type { SkillReferenceFile } from "./official-skills.ts";

/** Migration namespace for the `@sigo/skills` bounded context (ADR-0031). */
export const SKILLS_NAMESPACE = "skills" as const;

/** Required SQLite table/index/trigger prefix for `@sigo/skills` in `bots.sqlite`. */
export const SKILLS_TABLE_PREFIX = "skill_" as const;

/** Companion HTTP API paths for the Skills context. */
export const SKILL_API_PATHS = {
  list: "/api/skills/list",
  get: "/api/skills/get",
  save: "/api/skills/save",
  delete: "/api/skills/delete",
  toggle: "/api/skills/toggle",
  forkOfficial: "/api/skills/fork-official",
  importSkill: "/api/skills/import",
  exportSkill: "/api/skills/export",
  previewRevocation: "/api/skills/revocation/preview",
  executeRevocation: "/api/skills/revocation/execute",
  listVersions: "/api/skills/versions",
  discoverWorkspace: "/api/skills/workspace/discover",
  catalog: "/api/skills/catalog",
} as const;

export const SKILL_SLUG_PATTERN: RegExp = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;

export const ALLOWED_SKILL_REFERENCE_EXTENSIONS: readonly string[] = [
  ".md",
  ".txt",
  ".json",
  ".yaml",
  ".yml",
  ".toml",
  ".csv",
];

/** Maximum size in bytes for a single SKILL.md or reference text file (128 KiB). */
export const MAX_SKILL_FILE_BYTES: number = 128 * 1024;

/** Maximum number of relative reference text files per skill directory. */
export const MAX_SKILL_REFERENCE_FILES = 24;

/** Normalize a candidate name or slug into a safe lowercase kebab-case skill slug. */
export function normalizeSkillSlug(raw: string): string {
  const normalized = raw
    .trim()
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, "-")
    .replaceAll(/^-+|-+$/g, "")
    .slice(0, 64)
    .replaceAll(/-+$/g, "");
  return normalized;
}

/**
 * Validate that a skill reference file path is a safe relative text path:
 * - POSIX relative path (no leading `/`, no `\`, no `..`, no null bytes, no dot-prefixed segments)
 * - Cannot be `SKILL.md` itself
 * - Must end with one of the whitelisted text extensions.
 */
export function isSafeRelativeReferencePath(filePath: string): boolean {
  if (!filePath || filePath.length > 240) return false;
  if (filePath.includes("\0") || filePath.includes("\\")) return false;
  if (filePath.startsWith("/") || /^[a-zA-Z]:/.test(filePath)) return false;
  const segments = filePath.split("/");
  if (segments.length === 0 || segments.length > 6) return false;
  for (const segment of segments) {
    if (!segment || segment === "." || segment === ".." || segment.startsWith(".")) return false;
    if (!/^[a-zA-Z0-9._-]+$/.test(segment)) return false;
  }
  const lower = filePath.toLowerCase();
  if (lower === "skill.md") return false;
  return ALLOWED_SKILL_REFERENCE_EXTENSIONS.some((ext) => lower.endsWith(ext));
}

export interface ParsedSkillMarkdown {
  readonly name?: string | undefined;
  readonly description?: string | undefined;
  readonly version?: string | undefined;
  readonly frontmatter: Readonly<Record<string, string>>;
  readonly body: string;
}

/**
 * Parse YAML-style `---` frontmatter from a standard `SKILL.md` file.
 * Keeps parsing deterministic and dependency-free while preserving the markdown body verbatim.
 */
export function parseSkillMarkdown(raw: string): ParsedSkillMarkdown {
  const normalized = raw.replaceAll("\r\n", "\n");
  if (!normalized.startsWith("---\n")) {
    return { frontmatter: {}, body: normalized.trim() };
  }
  const endIdx = normalized.indexOf("\n---", 4);
  if (endIdx === -1) {
    return { frontmatter: {}, body: normalized.trim() };
  }
  const headerBlock = normalized.slice(4, endIdx);
  const afterEnd = normalized.slice(endIdx + 4);
  const body = afterEnd.replace(/^\n+/, "").trim();
  const frontmatter: Record<string, string> = {};
  for (const rawLine of headerBlock.split("\n")) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    const key = line.slice(0, colon).trim().toLowerCase();
    let value = line.slice(colon + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (key && value) {
      frontmatter[key] = value;
    }
  }
  return {
    ...(frontmatter["name"] !== undefined && { name: frontmatter["name"] }),
    ...(frontmatter["description"] !== undefined && { description: frontmatter["description"] }),
    ...(frontmatter["version"] !== undefined && { version: frontmatter["version"] }),
    frontmatter,
    body,
  };
}

function escapeFrontmatterValue(value: string): string {
  const singleLine = value.replaceAll(/\r?\n/g, " ").trim();
  if (/[:#[\]{}&*!|>'"%@`]/.test(singleLine)) {
    return JSON.stringify(singleLine);
  }
  return singleLine;
}

/** Format canonical `SKILL.md` content with standard YAML frontmatter and body. */
export function formatSkillMarkdown(input: {
  readonly name: string;
  readonly description: string;
  readonly body: string;
  readonly version?: string | undefined;
}): string {
  const parsedExisting = parseSkillMarkdown(input.body);
  const cleanBody = parsedExisting.body || `# ${input.name}`;
  const headerLines = [
    "---",
    `name: ${escapeFrontmatterValue(input.name)}`,
    `description: ${escapeFrontmatterValue(input.description)}`,
    ...(input.version ? [`version: ${escapeFrontmatterValue(input.version)}`] : []),
    "---",
  ];
  return `${headerLines.join("\n")}\n\n${cleanBody.trimEnd()}\n`;
}

/** Parsed `/` slash invocation extracted from the beginning of a chat composer message. */
export interface SlashSkillInvocation {
  readonly slug: string;
  readonly args: string;
}

/** Detect a leading `/skill-slug [optional prompt]` invocation in a chat message. */
export function parseSlashSkillInvocation(message: string): SlashSkillInvocation | undefined {
  const trimmed = message.trim();
  const match = /^\/([a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?)(?:\s+([\s\S]*))?$/i.exec(trimmed);
  if (!match?.[1]) return undefined;
  return {
    slug: match[1].toLowerCase(),
    args: match[2]?.trim() ?? "",
  };
}

export const SKILL_SOURCE_KINDS = [
  "official",
  "user",
  "imported",
  "tainted_turn",
  "workspace",
] as const;

export type SkillSourceKind = (typeof SKILL_SOURCE_KINDS)[number];

export const skillSourceKindSchema: z.ZodType<SkillSourceKind> = z.enum(SKILL_SOURCE_KINDS);

export const SKILL_TRUST_STATUSES = ["trusted", "untrusted"] as const;

export type SkillTrustStatus = (typeof SKILL_TRUST_STATUSES)[number];

export const skillTrustStatusSchema: z.ZodType<SkillTrustStatus> = z.enum(SKILL_TRUST_STATUSES);

export const SKILL_CREATORS = ["platform", "user", "bot", "import"] as const;

export type SkillCreator = (typeof SKILL_CREATORS)[number];

export const skillCreatorSchema: z.ZodType<SkillCreator> = z.enum(SKILL_CREATORS);

export const skillSlugSchema: z.ZodType<string> = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(SKILL_SLUG_PATTERN, "Skill slug must be lowercase alphanumeric with hyphens.");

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

/** Summary of a Skill (Official, User, Imported, Tainted-turn, or read-only Workspace). */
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
  readonly workspacePath?: string | undefined;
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
  workspacePath: z.string().max(4096).optional(),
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
  workspacePath: z.string().max(4096).optional(),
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

// ---- Request & Response Wire Schemas ----

export interface ListSkillsRequest {
  readonly botId?: string | undefined;
  readonly workspaceRoot?: string | undefined;
}

export const listSkillsRequestSchema: z.ZodType<ListSkillsRequest> = z.object({
  botId: z.string().min(1).max(64).optional(),
  workspaceRoot: z.string().min(1).max(4096).optional(),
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
  readonly workspaceRoot?: string | undefined;
}

export const getSkillRequestSchema: z.ZodType<GetSkillRequest> = z.object({
  slugOrId: z.string().trim().min(1).max(128),
  botId: z.string().min(1).max(64).optional(),
  workspaceRoot: z.string().min(1).max(4096).optional(),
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

export interface DiscoverWorkspaceSkillsRequest {
  readonly workspaceRoot: string;
}

export const discoverWorkspaceSkillsRequestSchema: z.ZodType<DiscoverWorkspaceSkillsRequest> =
  z.object({
    workspaceRoot: z.string().trim().min(1).max(4096),
  });

export interface DiscoverWorkspaceSkillsResponse {
  readonly workspaceRoot: string;
  readonly skills: readonly SkillSummary[];
}

export const discoverWorkspaceSkillsResponseSchema: z.ZodType<DiscoverWorkspaceSkillsResponse> =
  z.object({
    workspaceRoot: z.string().min(1).max(4096),
    skills: z.array(skillSummarySchema),
  });

export interface GetSkillCatalogRequest {
  readonly botId?: string | undefined;
  readonly workspaceRoot?: string | undefined;
  readonly maxTokens?: number | undefined;
}

export const getSkillCatalogRequestSchema: z.ZodType<GetSkillCatalogRequest> = z.object({
  botId: z.string().min(1).max(64).optional(),
  workspaceRoot: z.string().min(1).max(4096).optional(),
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
