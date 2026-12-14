import type { BotAutonomyLevel, BotModelReadiness, BotSummary } from "@sigo/bots/contract";
import { botComputerName } from "@sigo/model-access/headless";
import { ArrowRightLeft, Cloud, Laptop, Pause, Play, ShieldAlert, Trash2 } from "lucide-react";
import type { ReactNode } from "react";

import { cn } from "../../ui/index.ts";
import { BotModelSettingsSection } from "./bot-model-settings.tsx";

const AUTONOMY_OPTIONS: readonly {
  readonly id: BotAutonomyLevel;
  readonly label: string;
  readonly description: string;
}[] = [
  {
    id: "ask_everything",
    label: "Ask everything",
    description: "Pause and ask you for every question.",
  },
  {
    id: "routine_questions",
    label: "Routine questions",
    description: "Answer routine engineering prompts automatically; ask on product choices.",
  },
  {
    id: "all_except_guardrails",
    label: "All except guardrails",
    description: "Answer all non-guardrail prompts automatically.",
  },
];

/**
 * Settings tab of the Bot home panel: model, routines and connectors, delegated-answer level,
 * guardrails, runtime environment, pause/resume, and delete.
 */
export function BotHomeSettingsTab({
  environmentId,
  bot,
  modelReadiness,
  isPaused,
  updatingBot,
  updatingPolicy,
  deletingBot,
  triggersAndAutomationsSlot,
  connectedServicesSlot,
  onTogglePause,
  onUpdateAutonomy,
  onDeleteRequest,
  onOpenMigration,
}: {
  readonly environmentId: string;
  readonly bot: BotSummary;
  readonly modelReadiness: BotModelReadiness | undefined;
  readonly isPaused: boolean;
  readonly updatingBot: boolean;
  readonly updatingPolicy: boolean;
  readonly deletingBot: boolean;
  readonly triggersAndAutomationsSlot: ReactNode | undefined;
  readonly connectedServicesSlot: ReactNode | undefined;
  readonly onTogglePause: () => void;
  readonly onUpdateAutonomy: (level: BotAutonomyLevel) => void;
  readonly onDeleteRequest: () => void;
  readonly onOpenMigration: ((direction: "to_cloud" | "to_local") => void) | undefined;
}) {
  return (
    <div className="flex flex-col gap-4">
      <BotModelSettingsSection
        environmentId={environmentId}
        botId={bot.id}
        computerLabel={botComputerName(bot.runtime)}
        modelReadiness={modelReadiness}
      />

      {triggersAndAutomationsSlot}
      {connectedServicesSlot}

      <section aria-label="Autonomy level" className="flex flex-col gap-1.5">
        <h3 className="m-0 px-1 text-body font-bold text-fg">Delegated-answer level</h3>
        <div
          role="radiogroup"
          aria-label="Delegated-answer level"
          className="overflow-hidden rounded-card bg-fill-regular"
        >
          {AUTONOMY_OPTIONS.map((opt, index) => {
            const active = bot.autonomyLevel === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                role="radio"
                aria-checked={active}
                disabled={updatingPolicy}
                data-slot="bot-autonomy-option"
                data-autonomy={opt.id}
                onClick={() => onUpdateAutonomy(opt.id)}
                className={cn(
                  "flex w-full cursor-pointer flex-col gap-0.5 border-0 bg-transparent px-3 py-2.5 text-left transition-colors outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus disabled:opacity-50",
                  index > 0 && "border-t border-line-hair",
                  active && "bg-fill-selected",
                )}
              >
                <span className="text-body font-medium text-fg">{opt.label}</span>
                <span className="text-caption text-fg-subtle">{opt.description}</span>
              </button>
            );
          })}
        </div>
      </section>

      <section aria-label="Guardrails" className="flex flex-col gap-1.5">
        <h3 className="m-0 px-1 text-body font-bold text-fg">
          Guardrails{" "}
          <span className="font-normal text-fg-subtle">
            {bot.guardrails.filter((g) => g.enabled).length} active
          </span>
        </h3>
        <div className="overflow-hidden rounded-card bg-fill-regular">
          {bot.guardrails.map((rule, index) => (
            <div
              key={rule.id}
              data-slot="bot-guardrail-row"
              data-rule-id={rule.id}
              className={cn(
                "flex items-start gap-2.5 px-3 py-2.5",
                index > 0 && "border-t border-line-hair",
              )}
            >
              <ShieldAlert
                aria-hidden="true"
                className="mt-0.5 size-3.5 flex-none text-status-attention"
              />
              <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="text-body font-medium text-fg">{rule.label}</span>
                <span className="text-caption text-fg-subtle">Always requires your approval</span>
              </div>
            </div>
          ))}
        </div>
      </section>

      {onOpenMigration && (
        <section
          aria-label="Runtime environment"
          data-slot="bot-runtime-settings"
          className="flex flex-col gap-1.5"
        >
          <h3 className="m-0 px-1 text-body font-bold text-fg">Runtime environment</h3>
          <div className="overflow-hidden rounded-card bg-fill-regular">
            <div className="flex min-h-11 items-center gap-2.5 px-3 py-2 text-body text-fg">
              {bot.runtime === "cloud" ? (
                <Cloud aria-hidden="true" className="size-4 flex-none text-fg-muted" />
              ) : (
                <Laptop aria-hidden="true" className="size-4 flex-none text-fg-muted" />
              )}
              <span className="min-w-0 flex-1 truncate">
                {bot.runtime === "cloud" ? "Cloud environment" : "This computer"}
              </span>
            </div>
            <button
              type="button"
              data-slot="bot-settings-migrate-button"
              onClick={() => onOpenMigration(bot.runtime === "cloud" ? "to_local" : "to_cloud")}
              className="flex h-11 w-full cursor-pointer items-center gap-2.5 border-0 border-t border-line-hair bg-transparent px-3 text-left text-body text-fg transition-colors outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus"
            >
              <ArrowRightLeft aria-hidden="true" className="size-4 flex-none text-fg-muted" />
              <span className="flex-1">
                {bot.runtime === "cloud" ? "Move back to local" : "Move to cloud environment"}
              </span>
            </button>
          </div>
        </section>
      )}

      <section aria-label="Bot settings" className="flex flex-col gap-1.5">
        <h3 className="m-0 px-1 text-body font-bold text-fg">Bot settings</h3>
        <div className="overflow-hidden rounded-card bg-fill-regular">
          <button
            type="button"
            disabled={updatingBot}
            data-slot="bot-pause-button"
            onClick={onTogglePause}
            className="flex h-11 w-full cursor-pointer items-center gap-2.5 border-0 bg-transparent px-3 text-left text-body text-fg transition-colors outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus disabled:opacity-50"
          >
            {isPaused ? (
              <Play aria-hidden="true" className="size-4 flex-none text-fg-muted" />
            ) : (
              <Pause aria-hidden="true" className="size-4 flex-none text-fg-muted" />
            )}
            <span className="flex-1">{isPaused ? "Resume Bot" : "Pause Bot"}</span>
          </button>
          <button
            type="button"
            disabled={deletingBot}
            data-slot="bot-delete-button"
            onClick={onDeleteRequest}
            className="flex h-11 w-full cursor-pointer items-center gap-2.5 border-0 border-t border-line-hair bg-transparent px-3 text-left text-body text-danger transition-colors outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus disabled:opacity-50"
          >
            <Trash2 aria-hidden="true" className="size-4 flex-none" />
            <span className="flex-1">Delete Bot</span>
          </button>
        </div>
      </section>
    </div>
  );
}
