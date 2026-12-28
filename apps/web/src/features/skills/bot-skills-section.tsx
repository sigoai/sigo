import type { SkillSummary } from "@sigo/skills/contract";

import { toast } from "../../ui/index.ts";
import { useNow } from "../../ui/lib/clock.tsx";
import { SkillList, skillToggleRef } from "./bot-skill-rows.tsx";
import { useBotSkills } from "./skills-api.ts";

/**
 * Skills of one Bot: turns them on and off, and opens one, or Add a skill, as a page of their own.
 */
export function BotSkillsSection({
  environmentId,
  botId,
  botName,
  onOpenSkill,
  onImportSkill,
  onBack,
}: {
  readonly environmentId: string;
  readonly botId: string;
  readonly botName: string;
  readonly onOpenSkill: (slug: string) => void;
  readonly onImportSkill: () => void;
  readonly onBack: () => void;
}) {
  const { skills, toggleSkill } = useBotSkills(environmentId, botId);
  const now = useNow();

  function handleToggle(skill: SkillSummary, enabled: boolean) {
    toggleSkill.mutate(
      { skillRef: skillToggleRef(skill), enabled },
      {
        onError() {
          toast.error(`Could not turn ${skill.name} ${enabled ? "on" : "off"}.`);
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
      onBack={onBack}
    />
  );
}
