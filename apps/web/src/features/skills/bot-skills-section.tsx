import type { SkillSummary } from "@sigo/skills/contract";

import { toast } from "../../ui/index.ts";
import { useNow } from "../workbench/use-now.ts";
import { SkillList, skillToggleRef } from "./bot-skill-rows.tsx";
import { useBotSkills } from "./skills-api.ts";

/**
 * Skills section of Bot home's Materials tab: lists the Bot's skills by source, turns them on and
 * off with their Switch, and opens a skill or Import skill as a sub-view of the card.
 */
export function BotSkillsSection({
  environmentId,
  botId,
  botName,
  onOpenSkill,
  onImportSkill,
}: {
  readonly environmentId: string;
  readonly botId: string;
  readonly botName: string;
  readonly onOpenSkill: (slug: string) => void;
  readonly onImportSkill: () => void;
}) {
  const { skills, toggleSkill } = useBotSkills(environmentId, botId);
  const now = useNow();

  function handleToggle(skill: SkillSummary, enabled: boolean) {
    toggleSkill.mutate(
      { skillRef: skillToggleRef(skill), enabled },
      {
        onError() {
          toast.error(`Could not turn /${skill.slug} ${enabled ? "on" : "off"}.`);
        },
      },
    );
  }

  return (
    <SkillList
      skills={skills}
      botName={botName}
      now={now}
      togglingRef={toggleSkill.isPending ? toggleSkill.variables.skillRef : undefined}
      onToggle={handleToggle}
      onOpen={onOpenSkill}
      onImport={onImportSkill}
    />
  );
}
