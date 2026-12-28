import type { SkillSummary } from "@sigo/skills/contract";
import { groupSkillsForDisplay } from "@sigo/skills/headless";

import { cn, Switch } from "../../ui/index.ts";
import { BotHomePage, formatAgo } from "../bots/bot-home-card.tsx";
import { BOT_HOME_TITLES } from "../bots/bot-home-view.ts";
import {
  BOT_SETTINGS_PILL_ACTION_CLASS,
  BOT_SETTINGS_ROW_CLASS,
  BOT_SETTINGS_TEXT_ACTION_CLASS,
  BotSettingsNote,
  BotSettingsRowText,
  BotSettingsSection,
} from "../bots/bot-settings-section.tsx";

/** An untrusted skill stays out of the Skill catalog until you write its description. */
export function skillNeedsReview(skill: Pick<SkillSummary, "tainted" | "userAuthoredDescription">) {
  return skill.tainted && !skill.userAuthoredDescription;
}

/** The ref `toggleSkill` takes: Official skills by id, stored skills by slug. */
export function skillToggleRef(skill: Pick<SkillSummary, "sourceKind" | "id" | "slug">): string {
  return skill.sourceKind === "official" ? skill.id : skill.slug;
}

/** Inset 2px `line-focus` ring on the row while its stretched link has keyboard focus. */
const ROW_FOCUS_CLASS =
  "has-[>[data-row-link]:focus-visible]:ring-2 has-[>[data-row-link]:focus-visible]:ring-line-focus has-[>[data-row-link]:focus-visible]:ring-inset";

/**
 * One skill (DeskBotMaterials `view=skills`): its name and what it does, then a Switch for whether the
 * Bot uses it, or Review for one that was added from a file and not read yet. The row opens the
 * skill; its link lies under the Switch, so no control is inside another. A repository's own skills
 * are always on.
 */
function SkillRow({
  skill,
  botName,
  now,
  toggling,
  onToggle,
  onOpen,
}: {
  readonly skill: SkillSummary;
  readonly botName: string;
  readonly now: number;
  readonly toggling: boolean;
  readonly onToggle: (skill: SkillSummary, enabled: boolean) => void;
  readonly onOpen: (slug: string) => void;
}) {
  const needsReview = skillNeedsReview(skill);
  return (
    <div
      data-slot="bot-skill-row"
      data-skill-slug={skill.slug}
      data-skill-source={skill.sourceKind}
      data-skill-tainted={skill.tainted ? "true" : "false"}
      title={`/${skill.slug}`}
      className={cn(
        BOT_SETTINGS_ROW_CLASS,
        "relative transition-colors hover:bg-fill-hover",
        ROW_FOCUS_CLASS,
      )}
    >
      <button
        type="button"
        data-row-link=""
        onClick={() => onOpen(skill.slug)}
        className="flex min-w-0 flex-1 cursor-pointer items-center border-0 bg-transparent p-0 text-left text-fg outline-none after:absolute after:inset-0"
      >
        <BotSettingsRowText
          title={skill.name}
          sub={
            needsReview
              ? `Added ${formatAgo(skill.createdAt, now)}, not used yet`
              : skill.description
          }
        />
      </button>
      {needsReview && (
        // The whole row opens the skill, so this only says why.
        <span aria-hidden="true" className={BOT_SETTINGS_PILL_ACTION_CLASS}>
          Review
        </span>
      )}
      {!needsReview && skill.sourceKind === "checkout" && (
        <span className="flex-none text-body text-fg-subtle">From the repository</span>
      )}
      {!needsReview && skill.sourceKind !== "checkout" && (
        <Switch
          size="md"
          data-slot="bot-skill-switch"
          checked={skill.enabledForBot}
          disabled={toggling}
          aria-label={`${skill.name}: ${botName} uses it`}
          onCheckedChange={(enabled) => onToggle(skill, enabled)}
          className="relative"
        />
      )}
    </div>
  );
}

/** Skills, a page of Knowledge (DeskBotMaterials `view=skills`): those that wait to be read come first. */
export function SkillList({
  skills,
  botName,
  now,
  togglingRef,
  onToggle,
  onOpen,
  onImport,
  onBack,
}: {
  readonly skills: readonly SkillSummary[];
  readonly botName: string;
  readonly now: number;
  /** `skillToggleRef` of the skill whose Switch is saving. */
  readonly togglingRef?: string | undefined;
  readonly onToggle: (skill: SkillSummary, enabled: boolean) => void;
  readonly onOpen: (slug: string) => void;
  readonly onImport: () => void;
  readonly onBack: () => void;
}) {
  const { official, custom, untrusted, checkout } = groupSkillsForDisplay(skills);
  const ordered = [
    ...untrusted.filter(skillNeedsReview),
    ...official,
    ...custom,
    ...untrusted.filter((skill) => !skillNeedsReview(skill)),
    ...checkout,
  ];
  return (
    <BotHomePage
      title={BOT_HOME_TITLES.skills}
      to={BOT_HOME_TITLES.knowledge}
      onBack={onBack}
      action={
        <button
          type="button"
          data-slot="open-import-skill-button"
          aria-label="Add a skill"
          onClick={onImport}
          className={`${BOT_SETTINGS_TEXT_ACTION_CLASS} mr-0`}
        >
          Add…
        </button>
      }
    >
      {ordered.length === 0 && (
        <BotSettingsNote>With a skill, {botName} can do a thing step by step.</BotSettingsNote>
      )}
      <BotSettingsSection label={BOT_HOME_TITLES.skills} quiet lined data-slot="bot-skills-section">
        {ordered.map((skill) => (
          <SkillRow
            key={skill.id}
            skill={skill}
            botName={botName}
            now={now}
            toggling={togglingRef === skillToggleRef(skill)}
            onToggle={onToggle}
            onOpen={onOpen}
          />
        ))}
      </BotSettingsSection>
    </BotHomePage>
  );
}
