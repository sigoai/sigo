import {
  formatCooldownLabel,
  formatTriggerSummary,
  type RoutineSummary,
  type RoutineTriggerKind,
} from "@sigo/routines/contract";
import { formatConditionStateLabel, formatModelSlotLabel } from "@sigo/routines/headless";
import { Activity, Clock, Pencil, Trash2, Webhook } from "lucide-react";

import { cn } from "../../ui/index.ts";

function TriggerIcon({ kind }: { readonly kind: RoutineTriggerKind }) {
  if (kind === "schedule") return <Clock aria-hidden="true" className="size-3.5 text-fg-muted" />;
  if (kind === "condition")
    return <Activity aria-hidden="true" className="size-3.5 text-fg-muted" />;
  return <Webhook aria-hidden="true" className="size-3.5 text-fg-muted" />;
}

export function RoutineList({
  routines,
  togglePending,
  removePending,
  onToggle,
  onEdit,
  onDelete,
}: {
  readonly routines: readonly RoutineSummary[];
  readonly togglePending: boolean;
  readonly removePending: boolean;
  readonly onToggle: (routine: RoutineSummary) => void;
  readonly onEdit: (routine: RoutineSummary) => void;
  readonly onDelete: (routine: RoutineSummary) => void;
}) {
  return routines.length === 0 ? (
    <div
      data-slot="routines-empty"
      className="rounded-card bg-fill-regular px-3 py-2.5 text-body-sm text-fg-subtle"
    >
      No triggers configured yet. Add a Schedule, Condition, or Webhook above or ask in chat.
    </div>
  ) : (
    <div className="overflow-hidden rounded-card bg-fill-regular">
      {routines.map((routine, index) => (
        <div
          key={routine.id}
          data-slot="routine-row"
          data-routine-id={routine.id}
          data-trigger-kind={routine.trigger.kind}
          data-enabled={routine.enabled ? "true" : "false"}
          className={cn(
            "flex flex-col gap-1.5 px-3 py-2.5",
            index > 0 && "border-t border-line-hair",
          )}
        >
          <div className="flex items-center gap-2">
            <span className="grid size-6 flex-none place-items-center rounded-tile bg-surface-card">
              <TriggerIcon kind={routine.trigger.kind} />
            </span>
            <div className="flex min-w-0 flex-1 flex-col">
              <span className="truncate text-body font-medium text-fg">{routine.name}</span>
              <span className="truncate font-mono text-caption text-fg-subtle">
                {formatTriggerSummary(routine.trigger)}
              </span>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={routine.enabled}
              aria-label={`Toggle ${routine.name}`}
              data-slot="routine-toggle-switch"
              disabled={togglePending}
              onClick={() => onToggle(routine)}
              className={cn(
                "inline-flex h-6 cursor-pointer items-center rounded-capsule border-0 px-2 text-caption font-medium ring-1 ring-line-hair",
                routine.enabled ? "bg-fill-segment-on text-fg" : "bg-surface-card text-fg-subtle",
              )}
            >
              {routine.enabled ? "On" : "Off"}
            </button>
            <button
              type="button"
              aria-label={`Edit ${routine.name}`}
              data-slot="routine-edit-button"
              onClick={() => onEdit(routine)}
              className="grid size-6 cursor-pointer place-items-center rounded-capsule border-0 bg-transparent text-fg-subtle hover:bg-fill-hover hover:text-fg"
            >
              <Pencil aria-hidden="true" className="size-3.5" />
            </button>
            <button
              type="button"
              aria-label={`Delete ${routine.name}`}
              data-slot="routine-delete-button"
              disabled={removePending}
              onClick={() => onDelete(routine)}
              className="grid size-6 cursor-pointer place-items-center rounded-capsule border-0 bg-transparent text-fg-subtle hover:bg-fill-hover hover:text-danger"
            >
              <Trash2 aria-hidden="true" className="size-3.5" />
            </button>
          </div>
          <div className="flex flex-wrap items-center gap-1.5 pl-8 text-caption text-fg-subtle">
            <span>{formatModelSlotLabel(routine.modelSlot)}</span>
            <span>·</span>
            <span>{formatCooldownLabel(routine.cooldownMs)}</span>
            {routine.conditionState && (
              <>
                <span>·</span>
                <span data-slot="routine-condition-state">
                  {formatConditionStateLabel(routine.conditionState.state)}
                </span>
              </>
            )}
          </div>
        </div>
      ))}
    </div>
  );
}
