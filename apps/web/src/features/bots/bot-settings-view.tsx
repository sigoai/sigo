import type { BotAutonomyLevel, BotModelReadiness, BotSummary } from "@sigo/bots/contract";
import { botComputerName } from "@sigo/model-access/headless";
import { ChevronRight, ChevronsUpDown, Ellipsis } from "lucide-react";
import { useState, type ReactNode } from "react";

import {
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
  INSET_GROUP_CLASS,
  INSET_GROUP_DIVIDER_CLASS,
} from "../../ui/index.ts";
import { BotModelSettingsSection } from "./bot-model-settings.tsx";
import {
  BOT_SETTINGS_ROW_BUTTON_CLASS,
  BOT_SETTINGS_ROW_CLASS,
  BOT_SETTINGS_TEXT_ACTION_CLASS,
  BotSettingsRowText,
  BotSettingsSection,
} from "./bot-settings-section.tsx";

const AUTONOMY_OPTIONS: readonly {
  readonly id: BotAutonomyLevel;
  readonly label: string;
  readonly description: string;
}[] = [
  {
    id: "ask_everything",
    label: "Ask everything",
    description: "Pauses and asks you for every question.",
  },
  {
    id: "routine_questions",
    label: "Routine questions",
    description: "Answers routine engineering prompts for you; asks you on product choices.",
  },
  {
    id: "all_except_guardrails",
    label: "All except guardrails",
    description: "Answers every prompt for you except guardrails.",
  },
];

/**
 * The `⋯` menu in the Bot settings card bar (decision 0137): Pause or Resume, and Delete, which only
 * opens the confirmation.
 */
export function BotActionsMenu({
  botName,
  isPaused,
  updatingBot,
  deletingBot,
  onTogglePause,
  onRequestDelete,
}: {
  readonly botName: string;
  readonly isPaused: boolean;
  readonly updatingBot: boolean;
  readonly deletingBot: boolean;
  readonly onTogglePause: () => void;
  /** Opens the delete confirmation; nothing is deleted until it is confirmed. */
  readonly onRequestDelete: () => void;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={`More actions for ${botName}`}
          className="right-rail-icon-btn"
        >
          <Ellipsis aria-hidden="true" className="size-4" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem
          data-slot="bot-pause-button"
          disabled={updatingBot}
          onSelect={onTogglePause}
        >
          {isPaused ? "Resume Bot" : "Pause Bot"}
        </DropdownMenuItem>
        <DropdownMenuItem
          data-slot="bot-delete-button"
          variant="destructive"
          disabled={deletingBot}
          onSelect={onRequestDelete}
        >
          Delete Bot
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * Bot settings view of the Bot home panel (DeskBotChat `panel=settings`, decisions 0132–0137): Bot
 * model, Autonomy, Triggers and automations, Connected services, and Advanced, all in one section
 * pattern. Pause and Delete sit in the card bar's `BotActionsMenu`.
 */
export function BotSettingsView({
  environmentId,
  bot,
  modelReadiness,
  updatingPolicy,
  onUpdateAutonomy,
  onOpenMigration,
  onStartFresh,
  triggersAndAutomationsSlot,
  connectedServicesSlot,
  remoteMcpServersSlot,
}: {
  environmentId: string;
  bot: BotSummary;
  modelReadiness?: BotModelReadiness | undefined;
  updatingPolicy: boolean;
  onUpdateAutonomy: (level: BotAutonomyLevel) => void;
  onOpenMigration?: ((direction: "to_cloud" | "to_local") => void) | undefined;
  /** Asks before the Bot forgets this conversation (decision 0203). */
  onStartFresh?: (() => void) | undefined;
  triggersAndAutomationsSlot?: ReactNode | undefined;
  connectedServicesSlot?: ReactNode | undefined;
  /** Rows for the Advanced group, above Runs on. */
  remoteMcpServersSlot?: ReactNode | undefined;
}) {
  const [guardrailsOpen, setGuardrailsOpen] = useState(false);
  const computer = botComputerName(bot.runtime);
  const autonomy = AUTONOMY_OPTIONS.find((opt) => opt.id === bot.autonomyLevel);
  const activeGuardrails = bot.guardrails.filter((rule) => rule.enabled).length;

  return (
    <div className="flex flex-col gap-section-gap pt-0.5">
      <BotModelSettingsSection
        environmentId={environmentId}
        botId={bot.id}
        botName={bot.name}
        computerLabel={computer}
        modelReadiness={modelReadiness}
      />

      <BotSettingsSection label="Autonomy">
        <div className={INSET_GROUP_CLASS}>
          <div className="px-3 pt-2.5 pb-2.75">
            <div className="flex min-h-6 items-center gap-2.5">
              <span className="min-w-0 flex-1 text-body text-fg">Delegated answers</span>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button
                    type="button"
                    aria-label="Delegated-answer level"
                    disabled={updatingPolicy}
                    className="-mr-1.5 inline-flex h-6.5 flex-none cursor-pointer items-center gap-1 rounded-inner border-0 bg-transparent pr-1.5 pl-2 text-body whitespace-nowrap text-fg-muted transition-colors outline-none hover:bg-fill-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus disabled:cursor-default disabled:opacity-50"
                  >
                    {autonomy?.label}
                    <ChevronsUpDown aria-hidden="true" className="size-3 text-fg-subtle" />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuRadioGroup
                    value={bot.autonomyLevel}
                    onValueChange={(value) => {
                      const next = AUTONOMY_OPTIONS.find((opt) => opt.id === value);
                      if (next && next.id !== bot.autonomyLevel) onUpdateAutonomy(next.id);
                    }}
                  >
                    {AUTONOMY_OPTIONS.map((opt) => (
                      <DropdownMenuRadioItem
                        key={opt.id}
                        value={opt.id}
                        data-slot="bot-autonomy-option"
                        data-autonomy={opt.id}
                      >
                        {opt.label}
                      </DropdownMenuRadioItem>
                    ))}
                  </DropdownMenuRadioGroup>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
            <p className="m-0 mt-0.5 text-label text-fg-subtle">{autonomy?.description}</p>
          </div>
          <button
            type="button"
            aria-expanded={guardrailsOpen}
            data-slot="bot-guardrails-toggle"
            onClick={() => setGuardrailsOpen((open) => !open)}
            className={cn(BOT_SETTINGS_ROW_BUTTON_CLASS, INSET_GROUP_DIVIDER_CLASS)}
          >
            <BotSettingsRowText title="Guardrails" sub="Always need your approval" />
            <span className="flex-none text-body text-fg-subtle">{activeGuardrails} active</span>
            <ChevronRight
              aria-hidden="true"
              className={cn(
                "size-3 flex-none text-fg-subtle transition-transform",
                guardrailsOpen && "rotate-90",
              )}
            />
          </button>
          {guardrailsOpen &&
            bot.guardrails.map((rule) => (
              <div
                key={rule.id}
                data-slot="bot-guardrail-row"
                data-rule-id={rule.id}
                className={cn(BOT_SETTINGS_ROW_CLASS, INSET_GROUP_DIVIDER_CLASS)}
              >
                <span className="min-w-0 flex-1">{rule.label}</span>
              </div>
            ))}
          {onStartFresh && (
            <div className={cn(BOT_SETTINGS_ROW_CLASS, INSET_GROUP_DIVIDER_CLASS)}>
              <BotSettingsRowText title="This conversation" sub={`${bot.name} remembers it`} />
              <button
                type="button"
                data-slot="bot-fresh-start-button"
                onClick={onStartFresh}
                className={BOT_SETTINGS_TEXT_ACTION_CLASS}
              >
                Start fresh…
              </button>
            </div>
          )}
        </div>
      </BotSettingsSection>

      {triggersAndAutomationsSlot}
      {connectedServicesSlot}

      {(remoteMcpServersSlot || onOpenMigration) && (
        <BotSettingsSection label="Advanced">
          <div className={INSET_GROUP_CLASS}>
            {remoteMcpServersSlot}
            {onOpenMigration && (
              <div
                data-slot="bot-runtime-settings"
                className={cn(
                  BOT_SETTINGS_ROW_CLASS,
                  remoteMcpServersSlot && INSET_GROUP_DIVIDER_CLASS,
                )}
              >
                <BotSettingsRowText
                  title="Runs on"
                  sub={bot.runtime === "cloud" ? "Cloud computer" : "This computer"}
                />
                <button
                  type="button"
                  data-slot="bot-settings-migrate-button"
                  onClick={() => onOpenMigration(bot.runtime === "cloud" ? "to_local" : "to_cloud")}
                  className={BOT_SETTINGS_TEXT_ACTION_CLASS}
                >
                  Move…
                </button>
              </div>
            )}
          </div>
        </BotSettingsSection>
      )}
    </div>
  );
}
