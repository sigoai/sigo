import type { RoutineSummary } from "@sigo/routines/contract";
import { formatConditionStateLabel } from "@sigo/routines/headless";
import { Ellipsis } from "lucide-react";
import type { ReactNode } from "react";

import {
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  INSET_GROUP_DIVIDER_CLASS,
  Switch,
} from "../../ui/index.ts";
import { BOT_SETTINGS_ROW_CLASS, BotSettingsRowText } from "../bots/bot-settings-section.tsx";
import { formatRoutineTrigger, localOffsetMinutes } from "./routine-schedule.ts";

/** Quiet until the row is hovered or the trigger is focused or open. */
const ROW_MENU_TRIGGER =
  "grid size-6.5 flex-none cursor-pointer place-items-center rounded-inner border-0 bg-transparent text-fg-subtle opacity-60 transition-colors outline-none group-hover:opacity-100 hover:bg-fill-hover hover:text-fg focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-line-focus data-[state=open]:opacity-100";

/**
 * Routine rows of the Triggers and automations group (decision 0137): the row opens edit, a
 * `⋯` menu holds Edit and Delete, and a Switch turns the routine on or off. Renders rows only.
 */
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
  /** Asks to delete; the caller confirms before deleting. */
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
  const offsetMinutes = localOffsetMinutes();
  return routines.map((routine, index) => (
    <div
      key={routine.id}
      data-slot="routine-row"
      data-routine-id={routine.id}
      data-trigger-kind={routine.trigger.kind}
      data-enabled={routine.enabled ? "true" : "false"}
      className={cn(
        BOT_SETTINGS_ROW_CLASS,
        "group gap-1.5 transition-colors hover:bg-fill-hover",
        index > 0 && INSET_GROUP_DIVIDER_CLASS,
      )}
    >
      <button
        type="button"
        data-slot="routine-open-button"
        onClick={() => onEdit(routine)}
        className="flex min-w-0 flex-1 cursor-pointer border-0 bg-transparent p-0 text-left text-fg outline-none focus-visible:ring-2 focus-visible:ring-line-focus"
      >
        <BotSettingsRowText
          title={routine.name}
          sub={
            <span className="truncate">
              {formatRoutineTrigger(routine.trigger, offsetMinutes)}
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
      </button>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            aria-label={`More actions for ${routine.name}`}
            data-slot="routine-more-button"
            className={ROW_MENU_TRIGGER}
          >
            <Ellipsis aria-hidden="true" className="size-4" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem data-slot="routine-edit-button" onSelect={() => onEdit(routine)}>
            Edit
          </DropdownMenuItem>
          <DropdownMenuItem
            data-slot="routine-delete-button"
            variant="destructive"
            disabled={removePending}
            onSelect={() => onDelete(routine)}
          >
            Delete…
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <Switch
        aria-label={`Toggle ${routine.name}`}
        data-slot="routine-toggle-switch"
        size="md"
        checked={routine.enabled}
        disabled={togglePending}
        onCheckedChange={(enabled) => onToggle(routine, enabled)}
        className="ml-1"
      />
    </div>
  ));
}
