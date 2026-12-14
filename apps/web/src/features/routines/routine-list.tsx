import {
  formatCooldownLabel,
  formatTriggerSummary,
  type RoutineSummary,
} from "@sigo/routines/contract";
import { formatConditionStateLabel, formatModelSlotLabel } from "@sigo/routines/headless";
import { Pencil, Trash2 } from "lucide-react";
import type { ReactNode } from "react";

import { cn, INSET_GROUP_DIVIDER_CLASS, Switch } from "../../ui/index.ts";
import { BOT_SETTINGS_ROW_CLASS, BotSettingsRowText } from "../bots/bot-settings-section.tsx";

const ROW_ICON_BUTTON =
  "grid size-6 flex-none cursor-pointer place-items-center rounded-capsule border-0 bg-transparent text-fg-subtle transition-colors outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus";

/** Routine rows of the Triggers and automations group; renders rows only, the caller owns the group. */
export function RoutineList({
  routines,
  emptyAction,
  togglePending,
  removePending,
  onToggle,
  onEdit,
  onDelete,
}: {
  readonly routines: readonly RoutineSummary[];
  /** Shown in the empty row (`Add routine`). */
  readonly emptyAction: ReactNode;
  readonly togglePending: boolean;
  readonly removePending: boolean;
  readonly onToggle: (routine: RoutineSummary, enabled: boolean) => void;
  readonly onEdit: (routine: RoutineSummary) => void;
  readonly onDelete: (routine: RoutineSummary) => void;
}) {
  if (routines.length === 0) {
    return (
      <div data-slot="routines-empty" className={BOT_SETTINGS_ROW_CLASS}>
        <span className="min-w-0 flex-1 text-fg-subtle">No routines yet</span>
        {emptyAction}
      </div>
    );
  }
  return routines.map((routine, index) => (
    <div
      key={routine.id}
      data-slot="routine-row"
      data-routine-id={routine.id}
      data-trigger-kind={routine.trigger.kind}
      data-enabled={routine.enabled ? "true" : "false"}
      className={cn(BOT_SETTINGS_ROW_CLASS, index > 0 && INSET_GROUP_DIVIDER_CLASS)}
    >
      <BotSettingsRowText
        title={routine.name}
        sub={
          <span className="truncate">
            {[
              formatTriggerSummary(routine.trigger),
              formatModelSlotLabel(routine.modelSlot),
              formatCooldownLabel(routine.cooldownMs),
            ].join(" · ")}
            {routine.conditionState && (
              <>
                {" · "}
                <span data-slot="routine-condition-state">
                  {formatConditionStateLabel(routine.conditionState.state)}
                </span>
              </>
            )}
          </span>
        }
      />
      <button
        type="button"
        aria-label={`Edit ${routine.name}`}
        data-slot="routine-edit-button"
        onClick={() => onEdit(routine)}
        className={cn(ROW_ICON_BUTTON, "hover:text-fg")}
      >
        <Pencil aria-hidden="true" className="size-3.5" />
      </button>
      <button
        type="button"
        aria-label={`Delete ${routine.name}`}
        data-slot="routine-delete-button"
        disabled={removePending}
        onClick={() => onDelete(routine)}
        className={cn(ROW_ICON_BUTTON, "hover:text-danger")}
      >
        <Trash2 aria-hidden="true" className="size-3.5" />
      </button>
      <Switch
        aria-label={`Toggle ${routine.name}`}
        data-slot="routine-toggle-switch"
        size="md"
        checked={routine.enabled}
        disabled={togglePending}
        onCheckedChange={(enabled) => onToggle(routine, enabled)}
      />
    </div>
  ));
}
