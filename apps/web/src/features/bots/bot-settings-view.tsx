import type { BotAutonomyLevel, BotModelReadiness, BotSummary } from "@sigo/bots/contract";
import type { CloudUsageSummary } from "@sigo/cloud-environments/contract";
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
} from "../../ui/index.ts";
import { BotModelSettingsSection } from "./bot-model-settings.tsx";
import { cloudTimeLeft } from "./bot-place.ts";
import {
  BOT_SETTINGS_ROW_BUTTON_CLASS,
  BOT_SETTINGS_ROW_CLASS,
  BOT_SETTINGS_TEXT_ACTION_CLASS,
  BOT_SETTINGS_VALUE_MENU_CLASS,
  BotSettingsRowText,
  BotSettingsSection,
} from "./bot-settings-section.tsx";

const AUTONOMY_OPTIONS: readonly {
  readonly id: BotAutonomyLevel;
  readonly label: string;
  readonly description: string;
}[] = [
  {
    id: "answer_for_me",
    label: "Answer for me",
    description: "The Bot answers what it can judge and brings you the rest.",
  },
  {
    id: "ask_everything",
    label: "Ask me everything",
    description: "Every question of an agent comes to you.",
  },
];

/**
 * The `...` menu at the end of the tabs of Bot home (decision 0203): Pause or Resume, and Delete,
 * which only opens the confirmation.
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
          aria-label={`More for ${botName}`}
          title={`More for ${botName}`}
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
 * Settings (DeskBotMaterials `view=settings`): what it answers with, what it decides alone, what
 * starts it, what it is connected to, and the computer it works on.
 */
export function BotSettingsView({
  environmentId,
  bot,
  modelReadiness,
  updatingPolicy,
  onUpdateAutonomy,
  onOpenMigration,
  onStartFresh,
  cloudUsage,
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
  /** Asks before the Bot forgets this conversation (decision 0205). */
  onStartFresh?: (() => void) | undefined;
  cloudUsage?: CloudUsageSummary | undefined;
  triggersAndAutomationsSlot?: ReactNode | undefined;
  connectedServicesSlot?: ReactNode | undefined;
  /** Rows for the servers that only the owner adds, below the connected services. */
  remoteMcpServersSlot?: ReactNode | undefined;
}) {
  const [guardrailsOpen, setGuardrailsOpen] = useState(false);
  const computer = botComputerName(bot.runtime);
  const autonomy = AUTONOMY_OPTIONS.find((opt) => opt.id === bot.autonomyLevel);
  const activeGuardrails = bot.guardrails.filter((rule) => rule.enabled).length;

  return (
    <div className="flex flex-col gap-5.5">
      <BotModelSettingsSection
        environmentId={environmentId}
        botId={bot.id}
        botName={bot.name}
        computerLabel={computer}
        modelReadiness={modelReadiness}
      />

      <BotSettingsSection
        label="Working alone"
        description={`${bot.name} answers this agent for you. The agent keeps your access; Sigo does not sandbox it.`}
      >
        <div className={BOT_SETTINGS_ROW_CLASS}>
          <BotSettingsRowText title="When an agent asks" />
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                aria-label={`When an agent asks: ${autonomy?.label}`}
                data-slot="bot-autonomy-menu"
                disabled={updatingPolicy}
                className={BOT_SETTINGS_VALUE_MENU_CLASS}
              >
                <span className="truncate">{autonomy?.label}</span>
                <ChevronsUpDown aria-hidden="true" className="size-3 flex-none" />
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
                    <span className="flex min-w-0 flex-col">
                      <span>{opt.label}</span>
                      <span className="text-caption text-fg-muted">{opt.description}</span>
                    </span>
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
        <button
          type="button"
          aria-expanded={guardrailsOpen}
          data-slot="bot-guardrails-toggle"
          onClick={() => setGuardrailsOpen((open) => !open)}
          className={BOT_SETTINGS_ROW_BUTTON_CLASS}
        >
          <BotSettingsRowText title="Always asks you first" />
          <span className="flex-none text-body text-fg-subtle">
            {activeGuardrails} {activeGuardrails === 1 ? "thing" : "things"}
          </span>
          <ChevronRight
            aria-hidden="true"
            className={cn(
              "size-3 flex-none text-fg-subtle transition-transform",
              guardrailsOpen && "rotate-90",
            )}
          />
        </button>
        {guardrailsOpen && (
          <ul className="m-0 flex list-none flex-col gap-1 py-1 pr-2 pl-4 text-body text-fg-muted">
            {bot.guardrails.map((rule) => (
              <li key={rule.id} data-slot="bot-guardrail-row" data-rule-id={rule.id}>
                {rule.label}
              </li>
            ))}
          </ul>
        )}
        {onStartFresh && (
          <div className={BOT_SETTINGS_ROW_CLASS}>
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
      </BotSettingsSection>

      {triggersAndAutomationsSlot}
      {connectedServicesSlot}
      {remoteMcpServersSlot}

      {onOpenMigration && (
        <BotSettingsSection label="Computer" data-slot="bot-runtime-settings">
          <div className={BOT_SETTINGS_ROW_CLASS}>
            <BotSettingsRowText
              title="Works on"
              sub={bot.runtime === "cloud" && cloudUsage ? cloudTimeLeft(cloudUsage) : undefined}
            />
            <span className="flex-none text-body text-fg-subtle">
              {bot.runtime === "cloud" ? "Cloud computer" : "This computer"}
            </span>
            <button
              type="button"
              data-slot="bot-settings-migrate-button"
              onClick={() => onOpenMigration(bot.runtime === "cloud" ? "to_local" : "to_cloud")}
              className={BOT_SETTINGS_TEXT_ACTION_CLASS}
            >
              Move…
            </button>
          </div>
        </BotSettingsSection>
      )}
    </div>
  );
}
