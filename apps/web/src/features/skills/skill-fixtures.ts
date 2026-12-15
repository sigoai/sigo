import type { SkillDetail, SkillSummary, SkillVersionRecord } from "@sigo/skills/contract";

// Fixture builders for skill view tests and the Gallery; production code never imports this file.

export const FIXTURE_NOW = Date.UTC(2026, 11, 15, 12, 0);

export function skillSummary(slug: string, overrides: Partial<SkillSummary> = {}): SkillSummary {
  return {
    id: `skill_${slug}`,
    slug,
    name: slug,
    description: `Run ${slug}`,
    userAuthoredDescription: true,
    sourceKind: "user",
    trustStatus: "trusted",
    tainted: false,
    enabled: true,
    enabledForBot: true,
    inCatalog: true,
    activeVersionNumber: 1,
    versionCount: 1,
    referenceCount: 0,
    readOnly: false,
    createdAt: FIXTURE_NOW - 120_000,
    updatedAt: FIXTURE_NOW - 120_000,
    ...overrides,
  };
}

export function skillVersion(
  skillId: string,
  versionNumber: number,
  overrides: Partial<SkillVersionRecord> = {},
): SkillVersionRecord {
  return {
    id: `${skillId}_v${versionNumber}`,
    skillId,
    versionNumber,
    contentSha256: `sha_${versionNumber}`,
    name: `Version ${versionNumber} name`,
    description: `Version ${versionNumber} description`,
    userAuthoredDescription: true,
    skillMarkdown: `---\nname: v${versionNumber}\ndescription: d\n---\n\n# Body ${versionNumber}\n`,
    references: [],
    sourceKind: "user",
    tainted: false,
    createdBy: "user",
    createdAt: FIXTURE_NOW - versionNumber * 86_400_000,
    ...overrides,
  };
}

export function skillDetail(slug: string, overrides: Partial<SkillDetail> = {}): SkillDetail {
  return {
    ...skillSummary(slug),
    skillMarkdown: `---\nname: ${slug}\ndescription: Run ${slug}\n---\n\n# ${slug}\n\n1. Do it.\n`,
    references: [],
    versions: [],
    ...overrides,
  };
}
