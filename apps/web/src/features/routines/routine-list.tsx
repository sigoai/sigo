import type { RoutineSummary } from "@sigo/routines/contract";
import { formatConditionStateLabel } from "@sigo/routines/headless";
import { formatRoutineTrigger, localOffsetMinutes } from "@sigo/routines/headless";
import { Ellipsis } from "lucide-react";

import {
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Switch,
} from "../../ui/index.ts";
import {
  BOT_SETTINGS_ROW_CLASS,
  BotSettingsNote,
  BotSettingsRowText,
} from "../bots/bot-settings-section.tsx";

/** Quiet until the row is hovered or the trigger is focused or open. */
const ROW_MENU_TRIGGER =
  "grid size-6.5 flex-none cursor-pointer place-items-center rounded-inner border-0 bg-transparent text-fg-subtle opacity-60 transition-colors outline-none group-hover:opacity-100 hover:bg-fill-hover hover:text-fg focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-line-focus data-[state=open]:opacity-100";

/**
 * What starts the Bot by itself (decision 0233): the row opens history, a
 * `⋯` menu holds Edit and Delete, and a Switch turns the routine on or off. Renders rows only.
 */
export function RoutineList({
  routines,
  botName,
  togglePending,
  removePending,
  onToggle,
  onEdit,
  onOpen,
  onDelete,
}: {
  readonly routines: readonly RoutineSummary[];
  readonly botName: string;
  readonly togglePending: boolean;
  readonly removePending: boolean;
  readonly onToggle: (routine: RoutineSummary, enabled: boolean) => void;
  readonly onOpen: (routine: RoutineSummary) => void;
  readonly onEdit: (routine: RoutineSummary) => void;
  /** Asks to delete; the caller confirms before deleting. */
  readonly onDelete: (routine: RoutineSummary) => void;
}) {
  if (routines.length === 0) {
    return (
      <div data-slot="routines-empty">
        <BotSettingsNote>
          What {botName} does at a set time, or when something happens.
        </BotSettingsNote>
      </div>
    );
  }
  const offsetMinutes = localOffsetMinutes();
  return routines.map((routine) => (
    <div
      key={routine.id}
      data-slot="routine-row"
      data-routine-id={routine.id}
      data-trigger-kind={routine.trigger?.kind}
      data-enabled={routine.enabled ? "true" : "false"}
      className={cn(BOT_SETTINGS_ROW_CLASS, "group gap-1.5 transition-colors hover:bg-fill-hover")}
    >
      <button
        type="button"
        data-slot="routine-open-button"
        onClick={() => onOpen(routine)}
        className="flex min-w-0 flex-1 cursor-pointer border-0 bg-transparent p-0 text-left text-fg outline-none focus-visible:ring-2 focus-visible:ring-line-focus"
      >
        <BotSettingsRowText
          title={routine.name}
          sub={
            routine.trigger === null || routine.disabledReason !== null ? (
              <span data-slot="routine-disabled-reason">
                {routine.disabledReason ??
                  "It has nothing to watch. Edit it and choose another trigger."}
              </span>
            ) : (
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
            )
          }
        />
      </button>
      <RoutineMenu
        routine={routine}
        removePending={removePending}
        onEdit={onEdit}
        onDelete={onDelete}
      />
      <Switch
        aria-label={`Toggle ${routine.name}`}
        data-slot="routine-toggle-switch"
        size="md"
        checked={routine.enabled}
        disabled={togglePending || (!routine.enabled && !routine.canEnable)}
        onCheckedChange={(enabled) => onToggle(routine, enabled)}
        className="ml-1"
      />
    </div>
  ));
}

export function RoutineMenu({
  routine,
  removePending,
  onEdit,
  onDelete,
}: {
  readonly routine: RoutineSummary;
  readonly removePending: boolean;
  readonly onEdit?: (routine: RoutineSummary) => void;
  readonly onDelete: (routine: RoutineSummary) => void;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild disabled={removePending}>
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
        {onEdit && (
          <DropdownMenuItem data-slot="routine-edit-button" onSelect={() => onEdit(routine)}>
            Edit
          </DropdownMenuItem>
        )}
        <DropdownMenuItem
          data-slot="routine-delete-button"
          variant="destructive"
          disabled={removePending}
          onSelect={() => onDelete(routine)}
        >
          Delete&hellip;
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
