import type { SkillSummary } from "@sigo/skills/contract";
import { ShieldAlert, Sparkles } from "lucide-react";

import { thinScrollPointer } from "../../ui/index.ts";

/**
 * Popover shown above the Bot chat composer when the user types `/<prefix>` to invoke a Skill.
 * Displays enabled skills matching the typed prefix along with trust badges.
 */
export function SlashSkillMenu({
  suggestions,
  onSelect,
}: {
  readonly suggestions: readonly SkillSummary[];
  readonly onSelect: (skill: SkillSummary) => void;
}) {
  if (suggestions.length === 0) return null;

  return (
    <div
      data-slot="slash-skill-menu"
      role="listbox"
      aria-label="Invoke skill"
      {...thinScrollPointer}
      className="thin-scroll flex max-h-56 flex-col overflow-auto rounded-card bg-surface-popover p-1 shadow-rest ring-1 ring-line-hair"
    >
      {suggestions.map((skill) => (
        <button
          key={skill.id}
          type="button"
          role="option"
          aria-selected={false}
          data-slot="slash-skill-option"
          data-skill-slug={skill.slug}
          onClick={() => onSelect(skill)}
          className="flex w-full cursor-pointer items-start gap-2.5 rounded-row border-0 bg-transparent px-2.5 py-2 text-left transition-colors outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus"
        >
          <span className="mt-0.5 flex-none">
            {skill.tainted ? (
              <ShieldAlert aria-hidden="true" className="size-3.5 text-status-attention" />
            ) : (
              <Sparkles aria-hidden="true" className="size-3.5 text-fg-subtle" />
            )}
          </span>
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="flex items-center gap-2">
              <span className="font-mono text-label font-semibold text-fg">/{skill.slug}</span>
              <span className="truncate text-label text-fg-muted">{skill.name}</span>
              {skill.tainted && (
                <span className="ml-auto flex-none text-label font-medium text-status-attention">
                  Untrusted
                </span>
              )}
              {skill.sourceKind === "official" && (
                <span className="ml-auto flex-none text-label text-fg-subtle">Official</span>
              )}
            </span>
            <span className="truncate text-label text-fg-subtle">{skill.description}</span>
          </span>
        </button>
      ))}
    </div>
  );
}
