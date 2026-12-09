import {
  filterSlashSkills,
  parseSlashSkillInvocation,
  type SkillSummary,
  type SlashSkillInvocation,
} from "../contract.ts";

export {
  filterSlashSkills,
  parseSlashSkillInvocation,
  SKILLS_NAMESPACE,
  SKILLS_TABLE_PREFIX,
  type SkillSummary,
  type SlashSkillInvocation,
} from "../contract.ts";

/** Grouped skills projection shared across Web, Desktop, and Mobile Bot Home UIs. */
export interface GroupedSkillsView {
  readonly official: readonly SkillSummary[];
  readonly custom: readonly SkillSummary[];
  readonly untrusted: readonly SkillSummary[];
  readonly workspace: readonly SkillSummary[];
}

/** Partition skills into display sections (Official, Custom, Untrusted, Workspace). */
export function groupSkillsForDisplay(skills: readonly SkillSummary[]): GroupedSkillsView {
  const official: SkillSummary[] = [];
  const custom: SkillSummary[] = [];
  const untrusted: SkillSummary[] = [];
  const workspace: SkillSummary[] = [];

  for (const skill of skills) {
    if (skill.sourceKind === "official") {
      official.push(skill);
    } else if (skill.sourceKind === "workspace") {
      workspace.push(skill);
    } else if (skill.tainted) {
      untrusted.push(skill);
    } else {
      custom.push(skill);
    }
  }

  return { official, custom, untrusted, workspace };
}

/** Extract the live `/` slash completion query when the composer starts with `/<token>` (before first space). */
export function extractSlashQuery(draft: string): string | undefined {
  if (!draft.startsWith("/")) return undefined;
  const match = /^\/([a-z0-9-]*)$/i.exec(draft);
  if (!match) return undefined;
  return match[1] ?? "";
}

/** Build the matching slash-completion suggestions for the current composer draft. */
export function slashSuggestionsForDraft(
  draft: string,
  skills: readonly SkillSummary[],
): readonly SkillSummary[] {
  const query = extractSlashQuery(draft);
  if (query === undefined) return [];
  return filterSlashSkills(skills, query);
}

/** Format a chat draft after selecting a skill from the `/` slash menu. */
export function applySlashSkillSelection(slug: string, existingDraft?: string): string {
  const parsed: SlashSkillInvocation | undefined = existingDraft
    ? parseSlashSkillInvocation(existingDraft)
    : undefined;
  return parsed?.args ? `/${slug} ${parsed.args}` : `/${slug} `;
}

export * from "./queries.ts";
