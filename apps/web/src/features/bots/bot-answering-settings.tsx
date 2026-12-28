import {
  ANSWERING_TITLE,
  answeringLevels,
  answeringSentence,
  guardrailName,
  sigoGuarantees,
  type BotAutonomyLevel,
  type BotGuardrailRule,
} from "@sigo/bots/contract";

import { RadioGroup, RadioGroupRow } from "../../ui/index.ts";
import { BotHomePage } from "./bot-home-card.tsx";
import { BOT_HOME_TITLES } from "./bot-home-view.ts";
import { BotSettingsPageRow, BotSettingsSection } from "./bot-settings-section.tsx";

/**
 * When the Bot comes to its owner (DeskBotMaterials `view=asks`): the choice with what each answer means, and under it
 * what is asked in any case. The sentence of ADR-0104 stands where the choice is made.
 */
export function BotAsksPage({
  botName,
  level,
  guardrails,
  disabled = false,
  onChange,
  onOpenLimits,
  onBack,
}: {
  readonly botName: string;
  readonly level: BotAutonomyLevel;
  readonly guardrails: readonly BotGuardrailRule[];
  /** The level is being saved. */
  readonly disabled?: boolean | undefined;
  readonly onChange: (level: BotAutonomyLevel) => void;
  readonly onOpenLimits: () => void;
  readonly onBack: () => void;
}) {
  const levels = answeringLevels(botName);
  const always = guardrails.filter((rule) => rule.enabled);
  return (
    <BotHomePage title={ANSWERING_TITLE} to={BOT_HOME_TITLES.settings} onBack={onBack}>
      <RadioGroup
        className="gap-0"
        aria-label={ANSWERING_TITLE}
        value={level}
        disabled={disabled}
        onValueChange={(value) => {
          const next = levels.find(({ id }) => id === value);
          if (next) onChange(next.id);
        }}
      >
        {levels.map(({ id, label, about }) => (
          <RadioGroupRow
            key={id}
            value={id}
            data-slot="bot-answering-level"
            // The tick stands before the name, as in a menu.
            className="relative py-2 pl-8 [&>svg]:absolute [&>svg]:top-2.5 [&>svg]:left-2 [&>svg]:size-4 [&>svg]:text-fg"
          >
            <span className="block font-medium text-fg">{label}</span>
            <span className="block text-pretty text-fg-muted">{about}</span>
          </RadioGroupRow>
        ))}
      </RadioGroup>
      {always.length > 0 && (
        <BotSettingsSection label="Always asks you about">
          <ul className="m-0 list-none px-2 py-0 text-body text-fg">
            {always.map((rule) => (
              <li
                key={rule.id}
                data-slot="bot-guardrail-row"
                data-rule-id={rule.id}
                className="py-1.25"
              >
                {guardrailName(rule.label)}
              </li>
            ))}
          </ul>
        </BotSettingsSection>
      )}
      <div>
        <p className="m-0 mb-2 px-2 text-label text-pretty text-fg-muted">
          {answeringSentence(botName, level)}
        </p>
        <BotSettingsPageRow
          title={BOT_HOME_TITLES.limits}
          soft
          data-slot="bot-guarantees-row"
          onOpen={onOpenLimits}
        />
      </div>
    </BotHomePage>
  );
}

/** What holds at both levels, and what does not (DeskBotMaterials `view=limits`). */
export function BotLimitsPage({
  botName,
  onBack,
}: {
  readonly botName: string;
  readonly onBack: () => void;
}) {
  return (
    <BotHomePage title={BOT_HOME_TITLES.limits} to={ANSWERING_TITLE} onBack={onBack}>
      {sigoGuarantees(botName).map(({ title, lines }) => (
        <section key={title ?? "sure"} aria-label={title} className="px-2 text-body text-fg">
          {title && <h3 className="m-0 mb-1.5 text-label font-medium text-fg-muted">{title}</h3>}
          <ul className="m-0 list-disc p-0 pl-4.5">
            {lines.map((line) => (
              <li key={line} className="mt-1.5 text-pretty">
                {line}
              </li>
            ))}
          </ul>
        </section>
      ))}
    </BotHomePage>
  );
}
