import { z } from "zod";

/** Migration namespace for the `@sigo/skills` bounded context (ADR-0031). */
export const SKILLS_NAMESPACE = "skills" as const;

/** Required SQLite table/index/trigger prefix for `@sigo/skills` in `bots.sqlite`. */
export const SKILLS_TABLE_PREFIX = "skill_" as const;

/** Host daemon HTTP API paths for the Skills context. */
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
  discoverCheckout: "/api/skills/checkout/discover",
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
  "checkout",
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
