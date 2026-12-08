import { describe, expect, test } from "vitest";

import type { SkillSummary } from "../contract.ts";
import {
  applySlashSkillSelection,
  extractSlashQuery,
  groupSkillsForDisplay,
  slashSuggestionsForDraft,
} from "./index.ts";

function makeSkill(
  overrides: Partial<SkillSummary> & { slug: string; name: string },
): SkillSummary {
  return {
    id: `skill:${overrides.slug}`,
    description: `Description for ${overrides.name}`,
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
    createdAt: 0,
    updatedAt: 0,
    ...overrides,
  };
}

describe("@sigo/skills headless helpers", () => {
  test("groups skills into official, custom, untrusted, and workspace sections and filters `/` suggestions", () => {
    const skills: SkillSummary[] = [
      makeSkill({
        id: "official:issue-to-pr",
        slug: "issue-to-pr",
        name: "Issue -> PR",
        sourceKind: "official",
        readOnly: true,
      }),
      makeSkill({ slug: "release-notes", name: "Release notes" }),
      makeSkill({
        slug: "vendor-audit",
        name: "Vendor Audit",
        sourceKind: "imported",
        tainted: true,
        trustStatus: "untrusted",
        userAuthoredDescription: false,
        inCatalog: false,
      }),
      makeSkill({
        id: "workspace:repo-lint",
        slug: "repo-lint",
        name: "Repo Lint",
        sourceKind: "workspace",
        readOnly: true,
      }),
    ];

    const grouped = groupSkillsForDisplay(skills);
    expect(grouped.official.map((s) => s.slug)).toEqual(["issue-to-pr"]);
    expect(grouped.custom.map((s) => s.slug)).toEqual(["release-notes"]);
    expect(grouped.untrusted.map((s) => s.slug)).toEqual(["vendor-audit"]);
    expect(grouped.workspace.map((s) => s.slug)).toEqual(["repo-lint"]);

    expect(extractSlashQuery("/rel")).toBe("rel");
    expect(extractSlashQuery("/release-notes extra")).toBeUndefined();
    expect(slashSuggestionsForDraft("/rel", skills).map((s) => s.slug)).toEqual(["release-notes"]);
    expect(applySlashSkillSelection("issue-to-pr")).toBe("/issue-to-pr ");
  });
});
