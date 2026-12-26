import type { SkillSummary } from "@sigo/skills/contract";

import { toast } from "../../ui/index.ts";
import { useNow } from "../../ui/lib/clock.tsx";
import { SkillList, skillToggleRef } from "./bot-skill-rows.tsx";
import { useBotSkills } from "./skills-api.ts";

/**
 * Skills in Materials: turns them on and off, and opens one, or Add a skill, as a page over it.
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
    />
  );
}
