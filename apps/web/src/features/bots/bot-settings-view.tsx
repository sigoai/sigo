import type { BotAutonomyLevel, BotModelReadiness, BotSummary } from "@sigo/bots/contract";
import { botComputerName } from "@sigo/model-access/headless";
import { ChevronRight, ChevronsUpDown, Ellipsis } from "lucide-react";
import { useState, type ReactNode } from "react";

import {
  BotAvatar,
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
 * Bot settings view of the Bot home panel (DeskBotChat `panel=settings`, decisions 0132–0134): an
 * identity row whose More menu holds Pause and Delete, then Bot model, Autonomy, Triggers and
 * automations, Connected services, and Advanced, all in one section pattern.
 */
export function BotSettingsView({
  environmentId,
  bot,
  modelReadiness,
  isPaused,
  updatingBot,
  updatingPolicy,
  deletingBot,
  onTogglePause,
  onUpdateAutonomy,
  onRequestDelete,
  onOpenMigration,
  triggersAndAutomationsSlot,
  connectedServicesSlot,
  remoteMcpServersSlot,
}: {
  environmentId: string;
  bot: BotSummary;
  modelReadiness?: BotModelReadiness | undefined;
  isPaused: boolean;
  updatingBot: boolean;
  updatingPolicy: boolean;
  deletingBot: boolean;
  onTogglePause: () => void;
  onUpdateAutonomy: (level: BotAutonomyLevel) => void;
  /** Opens the delete confirmation; nothing is deleted until it is confirmed. */
  onRequestDelete: () => void;
  onOpenMigration?: ((direction: "to_cloud" | "to_local") => void) | undefined;
  triggersAndAutomationsSlot?: ReactNode | undefined;
  connectedServicesSlot?: ReactNode | undefined;
  /** Rows for the Advanced group, above Runtime environment. */
  remoteMcpServersSlot?: ReactNode | undefined;
}) {
  const [guardrailsOpen, setGuardrailsOpen] = useState(false);
  const computer = botComputerName(bot.runtime);
  const autonomy = AUTONOMY_OPTIONS.find((opt) => opt.id === bot.autonomyLevel);
  const activeGuardrails = bot.guardrails.filter((rule) => rule.enabled).length;

  return (
    <div className="flex flex-col gap-section-gap pt-0.5">
      <div className="flex items-center gap-2.5 pl-1">
        <BotAvatar
          seed={bot.avatar.seed}
          tone={bot.avatar.tone}
          muted={isPaused}
          className="size-row-dense"
        />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-body-lg font-semibold text-fg">{bot.name}</span>
          <span className="truncate text-label text-fg-subtle">Runs on {computer}</span>
        </span>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              aria-label={`More actions for ${bot.name}`}
              className="-mr-1.5 grid size-row-dense flex-none cursor-pointer place-items-center rounded-capsule border-0 bg-transparent text-fg-muted transition-colors outline-none hover:bg-fill-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus"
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
      </div>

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
                  title="Runtime environment"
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
