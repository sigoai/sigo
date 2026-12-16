import type { SkillSummary } from "@sigo/skills/contract";
import { groupSkillsForDisplay } from "@sigo/skills/headless";
import { BadgeCheck, Folder, Pencil, ShieldAlert } from "lucide-react";

import { cn, INSET_GROUP_CLASS, INSET_GROUP_DIVIDER_CLASS, Switch } from "../../ui/index.ts";
import { formatAgo } from "../bots/bot-home-card.tsx";
import {
  BOT_SETTINGS_TEXT_ACTION_CLASS,
  BotSettingsSection,
} from "../bots/bot-settings-section.tsx";

type SkillSource = "official" | "custom" | "untrusted" | "checkout";

/** An untrusted skill stays out of the Skill catalog until you write its description. */
export function skillNeedsReview(skill: Pick<SkillSummary, "tainted" | "userAuthoredDescription">) {
  return skill.tainted && !skill.userAuthoredDescription;
}

/** The ref `toggleSkill` takes: Official skills by id, stored skills by slug. */
export function skillToggleRef(skill: Pick<SkillSummary, "sourceKind" | "id" | "slug">): string {
  return skill.sourceKind === "official" ? skill.id : skill.slug;
}

const SOURCE_GLYPH = {
  official: { Icon: BadgeCheck, tone: "text-accent" },
  custom: { Icon: Pencil, tone: "text-fg-muted" },
  untrusted: { Icon: ShieldAlert, tone: "text-status-attention" },
  checkout: { Icon: Folder, tone: "text-fg-muted" },
} as const satisfies Record<SkillSource, { readonly Icon: unknown; readonly tone: string }>;

/** Inset 2px `line-focus` ring on the row while its stretched link has keyboard focus. */
const ROW_FOCUS_CLASS =
  "has-[>[data-row-link]:focus-visible]:ring-2 has-[>[data-row-link]:focus-visible]:ring-line-focus has-[>[data-row-link]:focus-visible]:ring-inset";

/**
 * One skill row (decision 0142): a bare 16px source glyph, `/slug` in mono and one line, then a
 * Switch for "available to {Bot}", or "Needs review" for an untrusted skill without your
 * description. The row's link is stretched over the whole row and the Switch sits above it, so no
 * control is nested in another. Repository skills have no Switch.
 */
function SkillRow({
  skill,
  source,
  divider,
  botName,
  now,
  toggling,
  onToggle,
  onOpen,
}: {
  readonly skill: SkillSummary;
  readonly source: SkillSource;
  readonly divider: boolean;
  readonly botName: string;
  readonly now: number;
  readonly toggling: boolean;
  readonly onToggle: (skill: SkillSummary, enabled: boolean) => void;
  readonly onOpen: (slug: string) => void;
}) {
  const needsReview = skillNeedsReview(skill);
  const off = !needsReview && !skill.enabledForBot;
  const { Icon, tone } = SOURCE_GLYPH[source];
  return (
    <div
      data-slot="bot-skill-row"
      data-skill-slug={skill.slug}
      data-skill-source={skill.sourceKind}
      data-skill-tainted={skill.tainted ? "true" : "false"}
      className={cn(
        "relative flex min-h-12 items-center gap-2.5 px-3 py-1.75 transition-colors first:rounded-t-card last:rounded-b-card hover:bg-fill-hover",
        ROW_FOCUS_CLASS,
        divider && INSET_GROUP_DIVIDER_CLASS,
      )}
    >
      <button
        type="button"
        data-row-link=""
        onClick={() => onOpen(skill.slug)}
        className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 border-0 bg-transparent p-0 text-left text-fg outline-none after:absolute after:inset-0"
      >
        <span
          aria-hidden="true"
          className={cn("grid w-4 flex-none place-items-center", off ? "text-fg-subtle" : tone)}
        >
          <Icon className="size-4" />
        </span>
        <span className="flex min-w-0 flex-1 flex-col">
          <span
            className={cn(
              "truncate font-mono text-body-sm font-medium",
              off ? "text-fg-muted" : "text-fg",
            )}
          >
            /{skill.slug}
          </span>{" "}
          <span className="truncate text-label text-fg-muted">
            {needsReview ? `Imported ${formatAgo(skill.createdAt, now)}` : skill.description}
          </span>
        </span>
      </button>
      {needsReview ? (
        <span className="flex-none text-label font-medium whitespace-nowrap text-status-attention">
          Needs review
        </span>
      ) : (
        source !== "checkout" && (
          <Switch
            size="md"
            data-slot="bot-skill-switch"
            checked={skill.enabledForBot}
            disabled={toggling}
            aria-label={`/${skill.slug} available to ${botName}`}
            onCheckedChange={(enabled) => onToggle(skill, enabled)}
            className="relative"
          />
        )
      )}
    </div>
  );
}

/**
 * Skills section of Bot home's Materials tab (DeskBotMaterials `view=list`): the head with the count
 * and "Import", then the skills grouped by source (Official, Custom, Untrusted, Repository).
 */
export function SkillList({
  skills,
  botName,
  now,
  togglingRef,
  onToggle,
  onOpen,
  onImport,
}: {
  readonly skills: readonly SkillSummary[];
  readonly botName: string;
  readonly now: number;
  /** `skillToggleRef` of the skill whose Switch is saving. */
  readonly togglingRef?: string | undefined;
  readonly onToggle: (skill: SkillSummary, enabled: boolean) => void;
  readonly onOpen: (slug: string) => void;
  readonly onImport: () => void;
}) {
  const grouped = groupSkillsForDisplay(skills);
  const groups = (
    [
      { source: "official", label: "Official", items: grouped.official },
      { source: "custom", label: "Custom", items: grouped.custom },
      { source: "untrusted", label: "Untrusted", items: grouped.untrusted },
      { source: "checkout", label: "Repository", items: grouped.checkout },
    ] as const
  ).filter((group) => group.items.length > 0);

  return (
    <BotSettingsSection
      label="Skills"
      count={skills.length}
      data-slot="bot-skills-section"
      description={`Commands ${botName} can run. Type / to use one.`}
      action={
        <button
          type="button"
          data-slot="open-import-skill-button"
          aria-label="Import a skill"
          onClick={onImport}
          className={BOT_SETTINGS_TEXT_ACTION_CLASS}
        >
          Import
        </button>
      }
    >
      {groups.map((group) => (
        <div key={group.source} className="flex flex-col gap-1.5 not-first:mt-1.5 first:mt-0.5">
          <h4 className="m-0 px-1 text-label font-medium text-fg-subtle">{group.label}</h4>
          <div className={INSET_GROUP_CLASS}>
            {group.items.map((skill, index) => (
              <SkillRow
                key={skill.id}
                skill={skill}
                source={group.source}
                divider={index > 0}
                botName={botName}
                now={now}
                toggling={togglingRef === skillToggleRef(skill)}
                onToggle={onToggle}
                onOpen={onOpen}
              />
            ))}
          </div>
        </div>
      ))}
    </BotSettingsSection>
  );
}
