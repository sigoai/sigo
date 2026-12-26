import {
  ANSWERING_TITLE,
  answeringLevels,
  answeringSentence,
  GUARANTEES_TITLE,
  sigoGuarantees,
  type BotAutonomyLevel,
} from "@sigo/bots/contract";
import { ChevronRight, ChevronsUpDown } from "lucide-react";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "../../ui/index.ts";
import {
  BOT_SETTINGS_ROW_BUTTON_CLASS,
  BOT_SETTINGS_ROW_CLASS,
  BOT_SETTINGS_VALUE_MENU_CLASS,
  BotSettingsRowText,
} from "./bot-settings-section.tsx";

/** Whom an agent's question goes to, with the sentence that says what Sigo does not do (DeskBotMaterials `view=settings`). */
export function BotAnsweringSettings({
  botName,
  level,
  disabled = false,
  onChange,
  onOpenGuarantees,
}: {
  readonly botName: string;
  readonly level: BotAutonomyLevel;
  /** The level is being saved, or the computer cannot be reached. */
  readonly disabled?: boolean | undefined;
  readonly onChange: (level: BotAutonomyLevel) => void;
  readonly onOpenGuarantees: () => void;
}) {
  const levels = answeringLevels(botName);
  const label = levels.find(({ id }) => id === level)?.label;
  return (
    <>
      <p className="m-0 px-2 pb-1 text-body leading-5 text-pretty text-fg-muted">
        {answeringSentence(botName, level)}
      </p>
      <div className={BOT_SETTINGS_ROW_CLASS}>
        <BotSettingsRowText title={ANSWERING_TITLE} />
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              aria-label={`${ANSWERING_TITLE}: ${label}`}
              data-slot="bot-answering-menu"
              disabled={disabled}
              className={BOT_SETTINGS_VALUE_MENU_CLASS}
            >
              <span className="truncate">{label}</span>
              <ChevronsUpDown aria-hidden="true" className="size-3 flex-none" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-70">
            <DropdownMenuRadioGroup
              value={level}
              onValueChange={(value) => {
                const next = levels.find(({ id }) => id === value);
                if (next && next.id !== level) onChange(next.id);
              }}
            >
              {levels.map(({ id, label: name, about }) => (
                <DropdownMenuRadioItem
                  key={id}
                  value={id}
                  data-slot="bot-answering-level"
                  className="py-1.5"
                >
                  <span className="flex min-w-0 flex-col">
                    <span className="font-medium">{name}</span>
                    <span className="text-pretty text-fg-muted">{about}</span>
                  </span>
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <button
        type="button"
        data-slot="bot-guarantees-row"
        onClick={onOpenGuarantees}
        className={BOT_SETTINGS_ROW_BUTTON_CLASS}
      >
        <BotSettingsRowText title={GUARANTEES_TITLE} />
        <ChevronRight aria-hidden="true" className="size-3 flex-none text-fg-subtle" />
      </button>
    </>
  );
}

/** What holds at both levels, and what does not (DeskBotMaterials `view=settingsLimits`), under the title of its page. */
export function BotGuarantees({ botName }: { readonly botName: string }) {
  return (
    <div className="flex flex-col gap-5.5 px-4 pt-1 pb-4 text-body leading-5 text-fg">
      {sigoGuarantees(botName).map(({ title, lines }) => (
        <section key={title} aria-label={title}>
          <h3 className="m-0 mb-1.5 text-label font-medium text-fg-muted">{title}</h3>
          <ul className="m-0 list-disc p-0 pl-4.5">
            {lines.map((line) => (
              <li key={line} className="mt-1.5 text-pretty">
                {line}
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
