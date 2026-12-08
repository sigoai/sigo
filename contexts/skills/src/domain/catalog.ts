import { estimateTokens } from "@sigo/bot-tooling";

import type { SkillCatalogEntry, SkillCatalogSnapshot, SkillSummary } from "../contract.ts";

/** Default token budget for the compact `SkillCatalog` projected into Bot prompts. */
export const DEFAULT_SKILL_CATALOG_MAX_TOKENS = 1200;

/** Default entry cap for the compact `SkillCatalog` projected into Bot prompts. */
export const DEFAULT_SKILL_CATALOG_MAX_ENTRIES = 32;

export interface BuildSkillCatalogOptions {
  readonly maxTokens?: number | undefined;
  readonly maxEntries?: number | undefined;
}

function sanitizeCatalogLine(text: string, maxChars: number): string {
  const collapsed = text.replaceAll(/\s+/g, " ").trim();
  if (collapsed.length <= maxChars) return collapsed;
  return `${collapsed.slice(0, Math.max(1, maxChars - 1))}…`;
}

/**
 * Determine whether a skill is eligible to enter a Bot's `SkillCatalog`:
 * - Must be enabled globally and enabled for the target Bot.
 * - Any tainted skill (imported or saved from a tainted turn) MUST have a
 *   `userAuthoredDescription` before it can enter `SkillCatalog`.
 */
export function isSkillCatalogEligible(
  skill: Pick<SkillSummary, "enabled" | "enabledForBot" | "tainted" | "userAuthoredDescription">,
): boolean {
  if (!skill.enabled || !skill.enabledForBot) return false;
  if (skill.tainted && !skill.userAuthoredDescription) return false;
  return true;
}

/**
 * Project enabled skills into a compact, token-bounded `SkillCatalog` prompt section
 * for progressive on-demand loading via `read_skill` (or `/` slash invocation).
 */
export function buildSkillCatalog(
  skills: readonly SkillSummary[],
  options: BuildSkillCatalogOptions = {},
): SkillCatalogSnapshot {
  const maxTokens = Math.max(
    128,
    Math.trunc(options.maxTokens ?? DEFAULT_SKILL_CATALOG_MAX_TOKENS),
  );
  const maxEntries = Math.max(
    1,
    Math.trunc(options.maxEntries ?? DEFAULT_SKILL_CATALOG_MAX_ENTRIES),
  );

  let excludedTaintedCount = 0;
  const eligible: SkillSummary[] = [];

  for (const skill of skills) {
    if (!skill.enabled || !skill.enabledForBot) continue;
    if (skill.tainted && !skill.userAuthoredDescription) {
      excludedTaintedCount += 1;
      continue;
    }
    eligible.push(skill);
  }

  // Deterministic ordering: official skills first, then user/tainted skills, then workspace read-only skills.
  const sourceOrder: Readonly<Record<SkillSummary["sourceKind"], number>> = {
    official: 0,
    user: 1,
    tainted_turn: 2,
    imported: 3,
    workspace: 4,
  };
  eligible.sort(
    (a, b) => sourceOrder[a.sourceKind] - sourceOrder[b.sourceKind] || a.slug.localeCompare(b.slug),
  );

  const headerLines = [
    "Available skills (load full instructions on demand with `read_skill` or invoke with `/<slug>`):",
  ];
  const lines: string[] = [...headerLines];
  const entries: SkillCatalogEntry[] = [];
  let truncatedCount = 0;

  for (const skill of eligible) {
    if (entries.length >= maxEntries) {
      truncatedCount += 1;
      continue;
    }
    const cleanDesc = sanitizeCatalogLine(skill.description, 180);
    const trustNote = skill.tainted ? " [untrusted]" : skill.readOnly ? " [read-only]" : "";
    const line = `- /${skill.slug} (${skill.name}${trustNote}): ${cleanDesc}`;
    const candidatePrompt = [...lines, line].join("\n");
    if (entries.length > 0 && estimateTokens(candidatePrompt) > maxTokens) {
      truncatedCount += 1;
      continue;
    }
    lines.push(line);
    entries.push({
      id: skill.id,
      slug: skill.slug,
      name: skill.name,
      description: cleanDesc,
      sourceKind: skill.sourceKind,
      tainted: skill.tainted,
      readOnly: skill.readOnly,
    });
  }

  if (truncatedCount > 0) {
    lines.push(
      `... (${truncatedCount} additional enabled ${truncatedCount === 1 ? "skill" : "skills"} omitted to respect catalog budget)`,
    );
  }

  const promptText = entries.length > 0 ? lines.join("\n") : "";
  return {
    entries,
    excludedTaintedCount,
    truncatedCount,
    estimatedTokens: promptText ? estimateTokens(promptText) : 0,
    maxTokens,
    promptText,
  };
}
